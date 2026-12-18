// #2390 exercises the real admin session, registry API and disposable PostgreSQL schema.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";
import { handleAiModelsApiRequest } from "~/lib/api/ai-models-api.server";

const key = randomUUID();
const email = `model-admin-${key}@ubc.ca`;
const password = "Test!2390-" + key;
let cookie: string;
let providerId: string;

beforeAll(async () => {
  await auth.api.signUpEmail({ body: { name: "Registry admin", email, password } });
  await prisma.user.update({ where: { email }, data: { role: "ADMIN", emailVerified: true } });
  const login = await auth.handler(
    new Request("http://localhost/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(login.status).toBe(200);
  cookie = login.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  const provider = await prisma.aIProvider.create({
    data: {
      name: "test-" + key,
      displayName: "Model integration",
      description: "Isolated provider",
    },
  });
  providerId = provider.id;
});

afterAll(async () => {
  // The provider owns only this suite's models. Its foreign key cascades on delete.
  if (providerId) await prisma.aIProvider.delete({ where: { id: providerId } });
  await prisma.user.deleteMany({ where: { email } });
});

type ModelRequest = Record<string, string | number | boolean | null>;

function send(method: string, path: string, body: ModelRequest) {
  return handleAiModelsApiRequest(
    new Request("http://localhost/api/ai-models" + path, {
      method,
      headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

it("rejects partial edits against stored limits and tool dependencies, then clears both limits", async () => {
  const modelId = "chat-" + key;
  const created = await send("POST", "", {
    providerId,
    modelId,
    type: "CHAT",
    name: "Test chat",
    description: "Admin API",
    maxTokens: 512,
    contextWindowTokens: 512,
    supportsTools: true,
    supportsParallelTools: true,
  });
  expect(created.status).toBe(201);
  const where = { providerId_modelId: { providerId, modelId } };
  const row = await prisma.aIModel.findUniqueOrThrow({ where });
  // Type each partial update independently so omitted fields stay absent.
  const invalidPatches: ModelRequest[] = [
    { maxTokens: 513 },
    { contextWindowTokens: 511 },
    { supportsTools: false },
  ];
  for (const patch of invalidPatches) {
    expect((await send("PATCH", "/" + row.id, patch)).status).toBe(400);
  }
  expect((await send("PATCH", "/" + row.id, { maxTokens: 0 })).status).toBe(422);
  expect(await prisma.aIModel.findUniqueOrThrow({ where })).toMatchObject({
    maxTokens: 512,
    contextWindowTokens: 512,
    supportsTools: true,
    supportsParallelTools: true,
  });
  expect(
    (await send("PATCH", "/" + row.id, { maxTokens: null, contextWindowTokens: null })).status,
  ).toBe(200);
  expect(await prisma.aIModel.findUniqueOrThrow({ where })).toMatchObject({
    maxTokens: null,
    contextWindowTokens: null,
  });
});

it("enforces the migration when a writer bypasses API validation", async () => {
  // Integration setup uses db push, which omits raw checks. Apply the reviewed
  // migration inside the same transaction as the intentionally rejected write.
  const sql = readFileSync(
    "prisma/migrations/20261217200000_model_request_window/migration.sql",
    "utf8",
  );
  await expect(
    prisma.$transaction(async (tx) => {
      const [check] = await tx.$queryRaw<{ present: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ai_models'::regclass
        AND conname = 'ai_models_request_window_check') AS present`;
      if (!check.present) await tx.$executeRawUnsafe(sql);
      const row = await tx.aIModel.create({
        data: {
          providerId,
          modelId: "window-" + key,
          type: "CHAT",
          name: "Window",
          description: "Test",
          maxTokens: 512,
          contextWindowTokens: 512,
        },
      });
      await tx.aIModel.update({ where: { id: row.id }, data: { contextWindowTokens: 511 } });
    }),
  ).rejects.toThrow(/ai_models_request_window_check/);
});
