/** Test Better Auth itself: the permanent course user is not sufficient to authenticate. */
import { randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { expect, it } from "vitest";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import {
  acquirePreviewLease,
  reapInvalidPreviewLeases,
  revokePreviewLease,
} from "~/lib/auth/student-preview-lease.server";
import { seedUser, seedCourse, enroll } from "../helpers/rbac";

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
