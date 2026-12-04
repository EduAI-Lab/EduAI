// @vitest-environment node
// #2269: a cut-off reply's late write and a retry or new turn interleave on real Postgres.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type Prisma } from "@prisma/client";
import prisma from "~/lib/prisma.server";
import {
  appendChatMessagesLocked,
  chatMessagesLockKey,
} from "~/lib/chat/chat-message-writes.server";
import { cleanupRbac, seedUser } from "../helpers/rbac";

const userIds: string[] = [];
let chatId: string;
/** The racing writer, on its own connection: the shared test client has only one. */
let other: PrismaClient;

function row(messageId: string, role: string, metadata: Record<string, string | boolean> = {}) {
  return {
    chatId,
    messageId,
    role,
    content: { id: messageId, role, content: messageId, metadata },
  } satisfies Prisma.ChatMessageCreateManyInput;
}

const partial = () => row("partial", "assistant", { incomplete: true, replyTo: "q1" });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Holds the chat's lock in another transaction until `release`, then runs `write` in it. */
function holdLock(write: (tx: Prisma.TransactionClient) => Promise<Prisma.BatchPayload>) {
  const held = deferred();
  const release = deferred();
  const done = other.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${chatMessagesLockKey(chatId)}))`;
    held.resolve();
    await release.promise;
    await write(tx);
  });
  return { held: held.promise, release: release.resolve, done };
}

const settlesWithin = (promise: Promise<boolean | void>, ms: number) =>
  Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);

async function storedIds() {
  const rows = await prisma.chatMessage.findMany({
    where: { chatId },
    orderBy: { position: "asc" },
    select: { messageId: true },
  });
  return rows.map((stored) => stored.messageId);
}

beforeAll(async () => {
  other = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL } } });
  await other.$connect();
  const user = await seedUser({ role: "STUDENT" });
  userIds.push(user.id);
});

beforeEach(async () => {
  const chat = await prisma.chat.create({ data: { userId: userIds[0] } });
  chatId = chat.id;
  await prisma.chatMessage.create({ data: row("q1", "user") });
});

afterAll(async () => {
  await prisma.chat.deleteMany({ where: { userId: { in: userIds } } });
  await cleanupRbac({ userIds });
  await other.$disconnect();
  await prisma.$disconnect();
});

describe("a late partial reply racing other writes to the chat (#2269)", () => {
  it("is skipped when a retry saves its reply while the partial waits to check", async () => {
    const retry = holdLock((tx) => tx.chatMessage.createMany({ data: [row("full", "assistant")] }));
    await retry.held;
    const late = appendChatMessagesLocked({ chatId, rows: [partial()], onlyAfterUserId: "q1" });

    expect(await settlesWithin(late, 300)).toBe(false);
    retry.release();
    await retry.done;
    expect(await late).toBe(false);
    expect(await storedIds()).toEqual(["q1", "full"]);
  });

  it("is replaced by a retry that waited for the partial's write", async () => {
    const late = holdLock((tx) => tx.chatMessage.createMany({ data: [partial()] }));
    await late.held;
    const retry = appendChatMessagesLocked({
      chatId,
      rows: [row("full", "assistant")],
      replacePartialOf: "q1",
    });

    expect(await settlesWithin(retry, 300)).toBe(false);
    late.release();
    await late.done;
    await retry;
    expect(await storedIds()).toEqual(["q1", "full"]);
  });

  it("stays before a new turn's question that waited for the partial's write", async () => {
    const late = holdLock((tx) => tx.chatMessage.createMany({ data: [partial()] }));
    await late.held;
    const nextTurn = appendChatMessagesLocked({ chatId, rows: [row("q2", "user")] });

    expect(await settlesWithin(nextTurn, 300)).toBe(false);
    late.release();
    await late.done;
    await nextTurn;
    expect(await storedIds()).toEqual(["q1", "partial", "q2"]);
  });

  it("is skipped once a new turn's question is saved", async () => {
    await appendChatMessagesLocked({ chatId, rows: [row("q2", "user")] });
    expect(
      await appendChatMessagesLocked({ chatId, rows: [partial()], onlyAfterUserId: "q1" }),
    ).toBe(false);
    expect(await storedIds()).toEqual(["q1", "q2"]);
  });
});
