/** Test the cookies returned by the public auth handler, not just direct lease creation. */
import { randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { expect, it, vi } from "vitest";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import { seedUser, seedCourse, enroll } from "../helpers/rbac";

/** Replay only cookie name/value pairs; attributes belong to Set-Cookie, not to the next request. */
function responseCookies(response: Response) {
  return response.headers
    .getSetCookie()
    .map((line) => line.split(";", 1)[0])
    .join("; ");
}

it.each(["exit", "logout"])(
  "switches all subsequent cookie requests to a student and handles %s",
  async (end) => {
    vi.stubEnv("STUDENT_PREVIEW_INTERACTIVE", "1");
    vi.stubEnv("STUDENT_PREVIEW_PROVISIONING", "1");
    const teacher = await seedUser({ role: "INSTRUCTOR" });
    const course = await seedCourse({ isPublished: true });
    try {
      await prisma.user.update({ where: { id: teacher.id }, data: { emailVerified: true } });
      await enroll(course.id, teacher.id, "INSTRUCTOR");
      const { authCookies, secret, baseURL } = await auth.$context;
      const token = randomUUID();
      const parent = await prisma.session.create({
        data: { userId: teacher.id, token, expiresAt: new Date(Date.now() + 3_600_000) },
      });
      const cookie = `${authCookies.sessionToken.name}=${encodeURIComponent(`${token}.${await makeSignature(token, secret)}`)}`;
      const post = (path: string, cookies: string) =>
        auth.handler(
          new Request(new URL(`/api/auth/${path}`, baseURL), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              cookie: cookies,
              origin: new URL(baseURL).origin,
            },
            body: JSON.stringify({ courseId: course.id }),
          }),
        );
      const started = await post("student-view/start", cookie);
      expect(started.status).toBe(200);
      expect(await started.json()).toEqual({ courseId: course.id });
      const learnerCookie = responseCookies(started);
      const student = await auth.api.getSession({
        headers: new Headers({ cookie: learnerCookie }),
      });
      expect(student?.user).toMatchObject({ role: "STUDENT", isTestStudent: true });
      const withoutOrigin = learnerCookie
        .split("; ")
        .filter((part) => !part.includes("preview_origin="))
        .join("; ");
      expect((await post("student-view/stop", withoutOrigin)).status).toBe(401);
      const ended = await post(end === "exit" ? "student-view/stop" : "sign-out", learnerCookie);
      expect(ended.status).toBe(200);
      expect(
        await auth.api.getSession({ headers: new Headers({ cookie: learnerCookie }) }),
      ).toBeNull();
      const restored = await auth.api.getSession({
        headers: new Headers({ cookie: responseCookies(ended) }),
      });
      if (end === "exit") expect(restored?.session.id).toBe(parent.id);
      else {
        expect(restored).toBeNull();
        expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
      }
    } finally {
      vi.unstubAllEnvs();
      await prisma.studentPreviewSession.deleteMany({ where: { courseId: course.id } });
      await prisma.course.delete({ where: { id: course.id } });
      await prisma.user.delete({ where: { id: teacher.id } });
    }
  },
);
