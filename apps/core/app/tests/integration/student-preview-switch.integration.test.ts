/** Replay cookies across Core's document form and the public auth handler, not just direct lease creation. */
import { randomUUID } from "node:crypto";
import { makeSignature } from "better-auth/crypto";
import { expect, it, vi } from "vitest";
import { auth } from "~/lib/auth/server";
import { action as confirm } from "~/routes/student-preview.$courseId";
import prisma from "~/lib/prisma.server";
import { seedUser, seedCourse, enroll } from "../helpers/rbac";
import type { RouteRequestBody } from "../helpers/route-fixtures";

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
      const post = (
        path: string,
        cookies: string,
        body: RouteRequestBody = { courseId: course.id },
      ) =>
        auth.handler(
          new Request(new URL(`/api/auth/${path}`, baseURL), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              cookie: cookies,
              origin: new URL(baseURL).origin,
            },
            body: JSON.stringify(body),
          }),
        );
      // The browser follows a document redirect. Losing either Set-Cookie means
      // the next page has the wrong identity or the instructor cannot be restored.
      const submitForm = async (intent: string, cookies: string) => {
        const url = new URL(`/student-preview/${course.id}`, baseURL);
        const response = await confirm({
          url,
          pattern: "/student-preview/:courseId",
          params: { courseId: course.id },
          context: {} as never,
          request: new Request(url, {
            method: "POST",
            headers: { cookie: cookies, origin: url.origin },
            body: new URLSearchParams({ intent }),
          }),
        });
        if (!(response instanceof Response))
          throw new Error(`Confirmation failed: ${response.init?.status}`);
        expect(response.status).toBe(303);
        expect(response.headers.get("Location")).toBe(`/courses/${course.id}`);
        expect(response.headers.get("Cache-Control")).toContain("no-store");
        return response;
      };
      const started =
        end === "exit"
          ? await submitForm("start", cookie)
          : await post("student-view/start", cookie);
      if (end === "logout") {
        expect(started.status).toBe(200);
        expect(await started.json()).toEqual({ courseId: course.id });
      }
      const learnerCookie = responseCookies(started);
      const student = await auth.api.getSession({
        headers: new Headers({ cookie: learnerCookie }),
      });
      expect(student?.user).toMatchObject({ role: "STUDENT", isTestStudent: true });
      // Direct Better Auth calls never enter the form or resource-route guards.
      if (end === "exit") {
        for (const [path, body] of [
          ["update-user", { name: "Changed" }],
          ["change-password", { currentPassword: "old", newPassword: "Different!Pass12" }],
          ["api-key/create", { name: "preview", expiresIn: 3600 }],
          ["api-key/delete", { keyId: "unused" }],
        ] as const) {
          const denied = await post(path, learnerCookie, body);
          expect(denied.status, path).toBe(403);
          expect(await denied.json()).toMatchObject({
            message: "Account changes are unavailable in student preview",
          });
        }
        expect(
          await prisma.user.findUniqueOrThrow({ where: { id: student!.user.id } }),
        ).toMatchObject({ name: "Test Student" });
        expect(await prisma.apikey.count({ where: { referenceId: student!.user.id } })).toBe(0);
      }
      const withoutOrigin = learnerCookie
        .split("; ")
        .filter((part) => !part.includes("preview_origin="))
        .join("; ");
      expect((await post("student-view/stop", withoutOrigin)).status).toBe(401);
      const ended =
        end === "exit"
          ? await submitForm("exit", learnerCookie)
          : await post("sign-out", learnerCookie);
      if (end === "logout") expect(ended.status).toBe(200);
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
