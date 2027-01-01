// @vitest-environment node
/** Check Better Auth accepts the reserved identity and credential format used by provisioning. */
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { hashPassword } from "better-auth/crypto";
import { expect, it } from "vitest";

it("signs in a synthetic address with a provisioned credential hash", async () => {
  const db = {
    user: [] as { id: string }[],
    account: [] as { accountId: string; userId: string; password: string }[],
    session: [] as unknown[],
    verification: [] as unknown[],
  };
  const auth = betterAuth({
    baseURL: "http://localhost:3000",
    secret: "contract-test-secret-contract-test-secret",
    database: memoryAdapter(db as never),
    emailAndPassword: { enabled: true },
  });
  const email = "test-123@temporary.eduai.invalid";
  const password = "test-password-for-contract";
  await auth.api.signUpEmail({ body: { email, password, name: "Temporary Test Student" } });
  const account = db.account[0]!;
  expect(account.accountId).toBe(db.user[0]!.id);
  account.password = await hashPassword(password);
  const result = await auth.api.signInEmail({ body: { email, password } });
  expect(result.user.email).toBe(email);
});
