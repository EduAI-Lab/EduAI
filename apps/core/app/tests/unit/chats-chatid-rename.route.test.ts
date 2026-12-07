// @vitest-environment node

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/prisma.server", () => ({
  default: {
    chat: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

import { action } from "~/routes/api/chats.$chatId";
import { auth } from "~/lib/auth/server";
import prisma from "~/lib/prisma.server";

function makeArgs(chatId: string, body: string) {
  return {
    request: new Request(`http://localhost/api/chats/${chatId}`, { method: "PATCH", body }),
    params: { chatId },
    context: {} as never,
  } as any;
}

function mockUser(id: string, role = "STUDENT") {
  vi.mocked(auth.api.getSession).mockResolvedValue({ user: { id, role } } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PATCH /api/chats/:chatId rename (#2302)", () => {
  it("returns 401 when unauthenticated", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null);
    const res = await action(makeArgs("chat-1", JSON.stringify({ title: "x" })));
    expect(res.status).toBe(401);
  });

  it("renames own chat with a trimmed title", async () => {
    mockUser("u1");
    const lastActive = new Date("2026-11-01T10:00:00Z");
    vi.mocked(prisma.chat.findFirst).mockResolvedValue({
      id: "chat-1",
      updatedAt: lastActive,
    } as never);
    vi.mocked(prisma.chat.update).mockResolvedValue({ id: "chat-1", title: "Recursion" } as never);
    const res = await action(makeArgs("chat-1", JSON.stringify({ title: "  Recursion  " })));
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ chat: { id: "chat-1", title: "Recursion" } });
    expect(prisma.chat.findFirst).toHaveBeenCalledWith({
      where: { id: "chat-1", userId: "u1" },
      select: { id: true, updatedAt: true },
    });
    // A rename keeps updatedAt, so the chat doesn't jump to the top of history.
    expect(prisma.chat.update).toHaveBeenCalledWith({
      where: { id: "chat-1" },
      data: { title: "Recursion", updatedAt: lastActive },
      select: { id: true, title: true },
    });
  });

  it.each([
    ["an empty title", JSON.stringify({ title: "   " })],
    ["a title over 80 chars", JSON.stringify({ title: "a".repeat(81) })],
    ["a missing title", JSON.stringify({})],
    ["a non-JSON body", "not json"],
  ])("returns 400 for %s", async (_label, body) => {
    mockUser("u1");
    const res = await action(makeArgs("chat-1", body));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({ error: expect.any(String) });
    expect(prisma.chat.update).not.toHaveBeenCalled();
  });

  it("returns 404 for another user's chat, ADMIN included", async () => {
    mockUser("admin-1", "ADMIN");
    vi.mocked(prisma.chat.findFirst).mockResolvedValue(null);
    const res = await action(makeArgs("chat-1", JSON.stringify({ title: "Mine now" })));
    expect(res.status).toBe(404);
    expect(prisma.chat.findFirst).toHaveBeenCalledWith({
      where: { id: "chat-1", userId: "admin-1" },
      select: { id: true, updatedAt: true },
    });
    expect(prisma.chat.update).not.toHaveBeenCalled();
  });
});
