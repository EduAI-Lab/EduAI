import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildAuthSubRequest } from "~/lib/auth/auth-handler-request";
import { auth } from "~/lib/auth/server";
import {
  createTemporaryTestUser,
  liveTemporaryTestUser,
  reapExpiredTemporaryTestUsers,
} from "~/lib/auth/temporary-test-users.server";
import prisma from "~/lib/prisma.server";
import { action as changeAccess } from "~/routes/api/admin.developer-access";
import { loader as developerMe } from "~/routes/api/developer.me";

const emails: string[] = [];
const password = "SuperSecret1!";

async function createAccount(role: "ADMIN" | "STUDENT") {
  const email = `developer-test-${randomUUID()}@ubc.ca`;
  emails.push(email);
  const base = new Request("http://localhost/auth/register");
  const signup = await auth.handler(
    buildAuthSubRequest("/api/auth/sign-up/email", base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Developer test", email, password }),
    }),
  );
  expect(signup.ok).toBe(true);
  const user = await prisma.user.update({
    where: { email },
    data: { role, emailVerified: true },
  });
  const signIn = await auth.handler(
    buildAuthSubRequest("/api/auth/sign-in/email", base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(signIn.ok).toBe(true);
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect(cookie).toBeTruthy();
  return { id: user.id, cookie };
}

async function createTemporaryAccount() {
  const user = await createTemporaryTestUser();
  emails.push(user.email);
  const base = new Request("http://localhost/auth/login");
  const signIn = await auth.handler(
    buildAuthSubRequest("/api/auth/sign-in/email", base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    }),
  );
  expect(signIn.ok).toBe(true);
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  expect(cookie).toBeTruthy();
  return { id: user.userId, cookie };
}

function routeArgs(path: string, cookie: string, body?: { userId: string; enabled: boolean }) {
  const request = new Request(`http://localhost${path}`, {
    method: body === undefined ? "GET" : "PATCH",
    headers: { cookie, "Content-Type": "application/json", origin: "http://localhost" },
    body: JSON.stringify(body),
  });
  return { request, params: {}, context: {} } as never;
}

let admin: Awaited<ReturnType<typeof createAccount>>;
let developer: Awaited<ReturnType<typeof createAccount>>;
let temporary: Awaited<ReturnType<typeof createAccount>>;
const oldEnabled = process.env.TEMPORARY_TEST_USERS_ENABLED;
const oldUrl = process.env.BETTER_AUTH_URL;

beforeAll(async () => {
  // The real creation and session paths require an explicitly enabled local origin.
  process.env.TEMPORARY_TEST_USERS_ENABLED = "1";
  process.env.BETTER_AUTH_URL = "http://localhost";
  admin = await createAccount("ADMIN");
  developer = await createAccount("STUDENT");
  temporary = await createTemporaryAccount();
});

afterAll(async () => {
  if (oldEnabled === undefined) delete process.env.TEMPORARY_TEST_USERS_ENABLED;
  else process.env.TEMPORARY_TEST_USERS_ENABLED = oldEnabled;
  if (oldUrl === undefined) delete process.env.BETTER_AUTH_URL;
  else process.env.BETTER_AUTH_URL = oldUrl;
  await prisma.user.deleteMany({ where: { email: { in: emails } } });
  await prisma.$disconnect();
});

describe("developer permission with real sessions and database", () => {
  it("expires and removes only the temporary identity", async () => {
    const expired = await createTemporaryAccount();
    const session = () => auth.api.getSession({ headers: new Headers({ cookie: expired.cookie }) });
    expect((await session())?.user.id).toBe(expired.id);
    expect(await liveTemporaryTestUser(expired.id)).toBe(true);
    await prisma.user.update({
      where: { id: expired.id },
      data: { temporaryTestUserExpiresAt: new Date(Date.now() - 60_000) },
    });
    expect(await liveTemporaryTestUser(expired.id)).toBe(false);
    expect(await session()).toBeNull();
    expect(await reapExpiredTemporaryTestUsers()).toBeGreaterThanOrEqual(1);
    expect(await prisma.user.findUnique({ where: { id: expired.id } })).toBeNull();
    expect(await prisma.user.findUnique({ where: { id: developer.id } })).not.toBeNull();
  });
  it("grants and revokes access on the next request without changing the platform role", async () => {
    const me = () => developerMe(routeArgs("/api/developer/me", developer.cookie));
    const change = (enabled: boolean) =>
      changeAccess(
        routeArgs("/api/admin/developer-access", admin.cookie, { userId: developer.id, enabled }),
      );
    expect((await me()).status).toBe(403);
    expect((await change(true)).status).toBe(200);
    const granted = await me();
    expect(granted.status).toBe(200);
    await expect(granted.json()).resolves.toMatchObject({ id: developer.id });
    expect(
      await prisma.user.findUnique({ where: { id: developer.id }, select: { role: true } }),
    ).toEqual({ role: "STUDENT" });
    expect((await change(false)).status).toBe(200);
    expect((await me()).status).toBe(403);
  });

  it("rejects non-admin changes and grants to signed-in temporary accounts", async () => {
    expect(
      (
        await changeAccess(
          routeArgs("/api/admin/developer-access", developer.cookie, {
            userId: developer.id,
            enabled: true,
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await changeAccess(
          routeArgs("/api/admin/developer-access", admin.cookie, {
            userId: temporary.id,
            enabled: true,
          }),
        )
      ).status,
    ).toBe(404);
    const session = await auth.api.getSession({
      headers: new Headers({ cookie: temporary.cookie }),
    });
    expect(session?.user.id).toBe(temporary.id);
    expect((await developerMe(routeArgs("/api/developer/me", temporary.cookie))).status).toBe(403);
  });
});
