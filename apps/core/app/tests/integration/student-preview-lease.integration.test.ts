/** Test Better Auth itself: the permanent course user is not sufficient to authenticate. */
import { randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { expect, it, vi } from "vitest";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import { appendChatMessagesLocked } from "~/lib/chat/chat-message-writes.server";
import {
  acquirePreviewLease,
  reapInvalidPreviewLeases,
  revokePreviewLease,
  retryPreviewCleanup,
  writeWithPreviewSession,
} from "~/lib/auth/student-preview-lease.server";
import { seedUser, seedCourse, enroll } from "../helpers/rbac";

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
