// @vitest-environment node
/** Restricted server entry points must reject the shared learner before consuming a body or token. */
import { expect, it, vi } from "vitest";
import { action as profile } from "~/routes/api/me";
import { action as provider } from "~/routes/api/user-provider-settings";
import { action as assistant } from "~/routes/api/assistant.settings";
import { action as reset } from "~/routes/api/assistant.settings.reset";
import { action as models } from "~/routes/api/assistant.settings.models";
import { action as settings } from "~/routes/settings";
import { action as canvas } from "~/routes/api/canvas.$";
import { action as onboarding } from "~/routes/onboarding.student-id";
import { action as join } from "~/routes/courses.self-enroll";
import { loader as complete } from "~/routes/courses.self-enroll.complete";
import { action as accept } from "~/routes/auth/accept-invitation";
import { action as register } from "~/routes/auth/register";
import { action as login } from "~/routes/auth/login";
import { action as forgot } from "~/routes/auth/forgot-password";
import { action as change } from "~/routes/auth/reset-password";
import { RouterContextProvider } from "react-router";

vi.mock("~/lib/auth/request-session.server", () => ({
  getRequestSession: vi.fn(async () => ({
    user: { id: "preview", role: "STUDENT", isTestStudent: true },
  })),
}));

const routes = [
  ["PATCH", "/api/me", profile],
  ["POST", "/api/user-provider-settings", provider],
  ["DELETE", "/api/user-provider-settings", provider],
  ["POST", "/api/assistant/settings", assistant],
  ["DELETE", "/api/assistant/settings", assistant],
  ["POST", "/api/assistant/settings/reset", reset],
  ["POST", "/api/assistant/settings/models", models],
  ["POST", "/settings", settings],
  ["POST", "/api/canvas/link-roster", canvas],
  ["POST", "/onboarding/student-id", onboarding],
  ["POST", "/courses/self-enroll", join],
  ["GET", "/courses/self-enroll/complete", complete],
  ["POST", "/auth/accept-invitation", accept],
  ["POST", "/auth/register", register],
  ["POST", "/auth/login", login],
  ["POST", "/auth/forgot-password", forgot],
  ["POST", "/auth/reset-password", change],
] as const;

it.each(routes)("denies preview %s %s before any account action", async (method, path, handle) => {
  const init: RequestInit = { method, headers: { cookie: "test=preview" } };
  if (method !== "GET") init.body = new URLSearchParams({ token: "test-only" });
  const request = new Request(new URL(path, "http://localhost"), init);
  // Resource APIs return Responses; document routes throw to reach the error boundary.
  const response = await handle({
    request,
    url: new URL(request.url),
    pattern: path,
    context: new RouterContextProvider(),
    params: {},
  }).catch((error) => {
    if (!(error instanceof Response)) throw error;
    return error;
  });
  expect(response).toBeInstanceOf(Response);
  expect(response).toHaveProperty("status", 403);
  expect(request.bodyUsed).toBe(false);
});
