/** Browser session switching for Core. Better Auth owns all session cookie signing and attributes. */
import { APIError, createAuthEndpoint, getSessionFromCtx } from "better-auth/api";
import { expireCookie, setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import prisma from "~/lib/prisma.server";
import { acquirePreviewLease, revokePreviewLease } from "./student-preview-lease.server";
import { isPasswordExpiredForUser } from "./password-expiry.server";

/** Disabled until both apps are ready; disabling new entries must never prevent exiting a preview. */
export function interactivePreviewEnabled() {
  return (
    process.env.STUDENT_PREVIEW_INTERACTIVE === "1" &&
    process.env.STUDENT_PREVIEW_PROVISIONING === "1"
  );
}

/** Session endpoints never accept a target user ID and never return either session token in JSON. */
export const studentPreviewPlugin = {
  id: "eduai-student-preview",
  endpoints: {
    startStudentView: createAuthEndpoint(
      "/student-view/start",
      {
        method: "POST",
        requireHeaders: true,
        body: z.object({ courseId: z.string().min(1).max(128) }),
      },
      async (ctx) => {
        if (!interactivePreviewEnabled()) throw new APIError("NOT_FOUND");
        const owner = await getSessionFromCtx(ctx);
        if (!owner || (await isPasswordExpiredForUser(owner.user.id)))
          throw new APIError("FORBIDDEN");
        const result = await acquirePreviewLease(owner.session.id, ctx.body.courseId);
        if (result.status === "busy")
          throw new APIError("CONFLICT", {
            message: "This preview is in use or awaiting cleanup.",
          });
        if (result.status !== "started") throw new APIError("FORBIDDEN");
        const learner = await ctx.context.internalAdapter.findUserById(result.lease.testUserId);
        if (!learner) throw new APIError("INTERNAL_SERVER_ERROR");
        const origin = ctx.context.createAuthCookie("preview_origin");
        const remember = !(await ctx.getSignedCookie(
          ctx.context.authCookies.dontRememberToken.name,
          ctx.context.secret,
        ));
        // This is a lease reference, not a bearer token for the instructor. Restoration also needs the matching student session.
        await ctx.setSignedCookie(
          origin.name,
          `${result.lease.id}:${remember ? "1" : "0"}`,
          ctx.context.secret,
          { ...origin.attributes, maxAge: 7200 },
        );
        await setSessionCookie(ctx, { user: learner, session: result.session }, true);
        return ctx.json({ courseId: result.lease.courseId });
      },
    ),
    stopStudentView: createAuthEndpoint(
      "/student-view/stop",
      { method: "POST", requireHeaders: true },
      async (ctx) => {
        const origin = ctx.context.createAuthCookie("preview_origin");
        const ref = await ctx.getSignedCookie(origin.name, ctx.context.secret);
        const child = await getSessionFromCtx(ctx);
        if (!ref || !child) throw new APIError("UNAUTHORIZED");
        const [id, remember] = ref.split(":");
        const lease = await prisma.studentPreviewSession.findFirst({
          where: { id, testSessionId: child.session.id, testUserId: child.user.id, endedAt: null },
          include: { instructorSession: true },
        });
        if (!lease) throw new APIError("FORBIDDEN");
        await revokePreviewLease(lease.id);
        expireCookie(ctx, origin);
        const parent =
          lease.instructorSession &&
          (await ctx.context.internalAdapter.findSession(lease.instructorSession.token));
        if (
          !parent ||
          parent.session.expiresAt <= new Date() ||
          parent.user.id !== lease.instructorUserId ||
          !parent.user.emailVerified ||
          parent.user.isActive === false
        )
          throw new APIError("UNAUTHORIZED");
        await setSessionCookie(ctx, parent, remember !== "1");
        return ctx.json({ courseId: lease.courseId });
      },
    ),
  },
};
