/** Test Better Auth itself: the permanent course user is not sufficient to authenticate. */
import { randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { expect, it, vi } from "vitest";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import { appendChatMessagesLocked } from "~/lib/chat/chat-message-writes.server";
import {
  acquirePreviewLease,
  livePreviewLease,
  reapInvalidPreviewLeases,
  revokePreviewLease,
  retryPreviewCleanup,
  writeWithPreviewSession,
} from "~/lib/auth/student-preview-lease.server";
import { cleanupRbac, seedUser, seedCourse, enroll } from "../helpers/rbac";

it("reports a failed sweep after cleaning later leases and succeeds after repair", async () => {
  const prefix = randomUUID();
  const courseIds: string[] = [];
  const userIds: string[] = [];
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("AI_TUTOR_SERVER_URL", "");
  try {
    const ordinary = await seedUser();
    userIds.push(ordinary.id);
    const rows = [];
    for (const suffix of ["a", "b"]) {
      const course = await seedCourse();
      courseIds.push(course.id);
      const learner = await seedUser();
      userIds.push(learner.id);
      await prisma.user.update({
        where: { id: learner.id },
        data: { isTestStudent: true, testStudentCourseId: course.id },
      });
      const chat = await prisma.chat.create({ data: { userId: learner.id, courseId: course.id } });
      const lease = await prisma.studentPreviewSession.create({
        data: {
          id: `${prefix}-${suffix}`,
          courseId: course.id,
          testUserId: suffix === "a" ? ordinary.id : learner.id,
          instructorUserId: ordinary.id,
          expiresAt: new Date(0),
        },
      });
      rows.push({ lease, learner, chat });
    }
    const [first, later] = rows;
    const protectedChat = await prisma.chat.create({ data: { userId: ordinary.id } });
    const chatById = (id: string) => prisma.chat.findUnique({ where: { id } });
    const leaseById = (id: string) => prisma.studentPreviewSession.findUnique({ where: { id } });

    await expect(reapInvalidPreviewLeases()).rejects.toThrow("Preview cleanup failed for 1 lease");
    expect(log).toHaveBeenCalledWith(
      "[PREVIEW_LEASE_REAP_FAILED]",
      expect.objectContaining({ leaseId: first.lease.id }),
    );
    expect(await chatById(protectedChat.id)).toBeTruthy();
    expect(await chatById(first.chat.id)).toBeTruthy();
    expect(await leaseById(first.lease.id)).toMatchObject({ endedAt: null });
    expect(await chatById(later.chat.id)).toBeNull();
    expect(await leaseById(later.lease.id)).toMatchObject({ endedAt: expect.any(Date) });

    await prisma.studentPreviewSession.update({
      where: { id: first.lease.id },
      data: { testUserId: first.learner.id },
    });
    await expect(reapInvalidPreviewLeases()).resolves.toBe(1);
    expect(await leaseById(first.lease.id)).toMatchObject({ endedAt: expect.any(Date) });
    expect(await chatById(first.chat.id)).toBeNull();
    expect(await chatById(protectedChat.id)).toBeTruthy();
  } finally {
    log.mockRestore();
    vi.unstubAllEnvs();
    await prisma.studentPreviewSession.deleteMany({ where: { courseId: { in: courseIds } } });
    await prisma.chat.deleteMany({ where: { userId: { in: userIds } } });
    await cleanupRbac({ courseIds, userIds });
  }
});

it("checks the instructor's current credential age on preview reads and writes", async () => {
  const teacher = await seedUser({ role: "INSTRUCTOR" });
  const courseIds: string[] = [];
  try {
    const course = await seedCourse();
    courseIds.push(course.id);
    await prisma.user.update({ where: { id: teacher.id }, data: { emailVerified: true } });
    await enroll(course.id, teacher.id, "INSTRUCTOR");
    vi.useFakeTimers({ toFake: ["Date"] });
    const now = new Date("2026-06-20T12:00:00.000Z");
    vi.setSystemTime(now);
    const parent = await prisma.session.create({
      data: { userId: teacher.id, token: randomUUID(), expiresAt: new Date(+now + 3600000) },
    });
    const result = await acquirePreviewLease(parent.id, course.id);
    if (result.status !== "started") throw new Error("Expected instructor preview");
    const writer = { sessionId: result.session.id, testUserId: result.lease.testUserId };
    const read = () => livePreviewLease(writer.sessionId, writer.testUserId);
    const write = vi.fn(async () => "written");
    const expectAllowed = async () => {
      expect(await read()).toMatchObject({ leaseId: result.lease.id });
      await expect(writeWithPreviewSession(writer, write)).resolves.toBe("written");
    };
    await expectAllowed();
    const account = await prisma.account.create({
      data: { userId: teacher.id, accountId: teacher.id, providerId: "credential" },
    });
    await expectAllowed();
    const boundary = new Date(now);
    boundary.setDate(boundary.getDate() - 365);
    await prisma.account.update({
      where: { id: account.id },
      data: { passwordChangedAt: boundary },
    });
    await expectAllowed();
    vi.setSystemTime(new Date(+now + 1));
    write.mockClear();
    await expect(writeWithPreviewSession(writer, write)).rejects.toThrow("Student preview ended");
    expect(write).not.toHaveBeenCalled();
    expect(await read()).toBeNull();

    vi.stubEnv("AI_TUTOR_SERVER_URL", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await reapInvalidPreviewLeases();
    expect(
      await prisma.studentPreviewSession.findUnique({ where: { id: result.lease.id } }),
    ).toMatchObject({ endedAt: expect.any(Date) });
    expect(await prisma.session.findUnique({ where: { id: writer.sessionId } })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    await prisma.studentPreviewSession.deleteMany({ where: { courseId: { in: courseIds } } });
    await cleanupRbac({ courseIds, userIds: [teacher.id] });
  }
});

it("holds the learner through a failed Tutor purge and rejects the first instructor's delayed write after reuse", async () => {
  const course = await seedCourse();
  const teachers = await Promise.all([
    seedUser({ role: "INSTRUCTOR" }),
    seedUser({ role: "INSTRUCTOR" }),
  ]);
  try {
    const parents = await Promise.all(
      teachers.map(async ({ id }) => {
        await prisma.user.update({ where: { id }, data: { emailVerified: true } });
        await enroll(course.id, id, "INSTRUCTOR");
        return prisma.session.create({
          data: { userId: id, token: randomUUID(), expiresAt: new Date(Date.now() + 3600000) },
        });
      }),
    );
    const a = await acquirePreviewLease(parents[0].id, course.id);
    if (a.status !== "started") throw new Error("Expected first lease");
    const { testUserId } = a.lease;
    // Capture A's session before exit; never look up the latest session by permanent user ID.
    const delayedWrite = () =>
      writeWithPreviewSession({ sessionId: a.session.id, testUserId }, (tx) =>
        tx.chat.create({ data: { userId: testUserId, courseId: course.id } }),
      );
    const thread = await delayedWrite();
    const appendReply = () =>
      appendChatMessagesLocked({
        chatId: thread.id,
        previewWriter: { sessionId: a.session.id, testUserId },
        rows: [{ chatId: thread.id, messageId: randomUUID(), role: "assistant", content: "reply" }],
      });
    expect(await appendReply()).toBe(true);
    // Hold the provider response until B has entered, then exercise the same append helper as a stream callback.
    let finishProvider!: () => void;
    const pendingReply = new Promise<void>((resolve) => {
      finishProvider = resolve;
    }).then(appendReply);
    vi.stubEnv("AI_TUTOR_SERVER_URL", "https://tutor.test");
    vi.stubEnv("EDUAI_API_KEY", "preview-test-only");
    const fetchPurge = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ leaseId: "wrong-lease", testUserId, courseId: course.id }),
      )
      .mockResolvedValueOnce(
        Response.json({ leaseId: a.lease.id, testUserId, courseId: course.id }),
      );
    vi.stubGlobal("fetch", fetchPurge);
    await revokePreviewLease(a.lease.id);
    expect(await prisma.chat.findUnique({ where: { id: thread.id } })).toBeNull();
    expect((await acquirePreviewLease(parents[1].id, course.id)).status).toBe("busy");
    expect(await retryPreviewCleanup(a.lease.id)).toBe(false);
    expect((await acquirePreviewLease(parents[1].id, course.id)).status).toBe("busy");
    // Cron must retry even though the learner and instructor have both stopped issuing requests.
    await reapInvalidPreviewLeases();
    const b = await acquirePreviewLease(parents[1].id, course.id);
    if (b.status !== "started") throw new Error("Expected reuse after acknowledgment");
    expect(b.lease.testUserId).toBe(testUserId);
    finishProvider();
    await expect(pendingReply).rejects.toThrow("Student preview ended");
    await expect(delayedWrite()).rejects.toThrow();
    expect(await prisma.chat.count({ where: { userId: testUserId } })).toBe(0);
    await writeWithPreviewSession({ sessionId: b.session.id, testUserId }, (tx) =>
      tx.chat.create({ data: { userId: testUserId } }),
    );
    await revokePreviewLease(a.lease.id);
    expect(await prisma.chat.count({ where: { userId: testUserId } })).toBe(1);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await prisma.studentPreviewSession.deleteMany({ where: { courseId: course.id } });
    await prisma.course.delete({ where: { id: course.id } });
    await prisma.user.deleteMany({ where: { id: { in: teachers.map((t) => t.id) } } });
  }
});

it("requires live teaching authority, caps the learner login, and keeps the course locked during cleanup", async () => {
  const teacher = await seedUser({ role: "INSTRUCTOR" });
  const course = await seedCourse({ isPublished: true });
  try {
    await prisma.user.update({ where: { id: teacher.id }, data: { emailVerified: true } });
    const parent = await prisma.session.create({
      data: { userId: teacher.id, token: randomUUID(), expiresAt: new Date(Date.now() + 86400000) },
    });
    expect((await acquirePreviewLease(parent.id, course.id)).status).toBe("denied");
    const enrollment = await enroll(course.id, teacher.id, "INSTRUCTOR");
    const before = Date.now();
    const result = await acquirePreviewLease(parent.id, course.id);
    if (result.status !== "started") throw new Error("Expected instructor preview");
    const { lease, session } = result;
    const { secret, authCookies } = await auth.$context;
    const token = `${session.token}.${await makeSignature(session.token, secret)}`;
    const headers = new Headers({
      cookie: `${authCookies.sessionToken.name}=${encodeURIComponent(token)}`,
    });
    expect(lease.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 7200000);
    expect(lease.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 7200000);
    expect(await auth.api.getSession({ headers })).toMatchObject({
      user: { id: lease.testUserId, role: "STUDENT", isTestStudent: true },
    });
    expect((await acquirePreviewLease(parent.id, course.id)).status).toBe("busy");
    await prisma.enrollment.update({ where: { id: enrollment.id }, data: { isActive: false } });
    expect(await auth.api.getSession({ headers })).toBeNull();
    await prisma.enrollment.update({ where: { id: enrollment.id }, data: { isActive: true } });
    await prisma.studentPreviewSession.update({
      where: { id: lease.id },
      data: { expiresAt: new Date(0) },
    });
    expect(await auth.api.getSession({ headers })).toBeNull();
    await prisma.studentPreviewSession.update({
      where: { id: lease.id },
      data: { expiresAt: lease.expiresAt },
    });
    await prisma.session.delete({ where: { id: parent.id } });
    expect(await auth.api.getSession({ headers })).toBeNull();
    const chat = await prisma.chat.create({
      data: { userId: lease.testUserId, courseId: course.id },
    });
    expect(await reapInvalidPreviewLeases()).toBeGreaterThanOrEqual(1);
    await revokePreviewLease(lease.id);
    expect(await prisma.chat.findUnique({ where: { id: chat.id } })).toBeNull();
    expect(
      await prisma.studentPreviewSession.findUnique({ where: { courseId: course.id } }),
    ).toMatchObject({ testSessionId: null, endedAt: expect.any(Date) });
  } finally {
    // Cleanup records deliberately survive session deletion; release only this fixture's lock.
    await prisma.studentPreviewSession.deleteMany({ where: { courseId: course.id } });
    await prisma.course.delete({ where: { id: course.id } });
    await prisma.user.delete({ where: { id: teacher.id } });
  }
});
