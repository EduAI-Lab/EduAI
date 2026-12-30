/** Protect the consumer wire contract without invoking a live provider. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  handleExtensionCompletion,
  handleExtensionTransaction,
} from "../../lib/extensions-v1/consumer-execution.server";

const mocks = vi.hoisted(() => ({
  grant: vi.fn(),
  admit: vi.fn(),
  start: vi.fn(),
  finish: vi.fn(),
  read: vi.fn(),
}));
vi.mock("../../lib/extensions-v1/consumer-auth.server", () => ({
  resolveConsumerGrant: mocks.grant,
}));
vi.mock("../../lib/extensions-v1/authorization.server", () => ({
  createExtensionAuthorization: () => ({ grant: vi.fn() }),
}));
vi.mock("../../lib/extensions-v1/transactions.server", () => ({
  admitCompletion: mocks.admit,
  startCompletion: mocks.start,
  finishCompletion: mocks.finish,
  readCompletion: mocks.read,
}));

const token = "A".repeat(43);
function request(
  payload: { resource_id: string; prompt: string; role_id?: string },
  key = "request_1",
) {
  return new Request("https://example.org/api/extensions/v1/completion", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(payload),
  });
}
const payload = { resource_id: "course", prompt: "Explain." };
const execute = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  mocks.grant.mockResolvedValue({ keyId: "key", scopes: ["completion:execute"] });
});
describe("consumer completion wire contract", () => {
  it("rejects identity overrides, missing keys and unconfigured providers before admission", async () => {
    expect(
      (await handleExtensionCompletion(request({ ...payload, role_id: "admin" }), "req", execute))
        .status,
    ).toBe(400);
    expect((await handleExtensionCompletion(request(payload, ""), "req", execute)).status).toBe(
      400,
    );
    expect(mocks.admit).not.toHaveBeenCalled();
    mocks.admit.mockResolvedValueOnce({ kind: "provider_unavailable" });
    expect((await handleExtensionCompletion(request(payload), "req")).status).toBe(503);
    expect(mocks.admit).toHaveBeenCalledWith(expect.objectContaining({ allowCreate: false }));
    expect(mocks.start).not.toHaveBeenCalled();
  });
  it("never executes on replay or conflict", async () => {
    mocks.admit.mockResolvedValueOnce({
      kind: "replayed",
      transactionId: "txn",
      status: "RUNNING",
    });
    mocks.read.mockResolvedValueOnce({ kind: "status", transactionId: "txn", status: "RUNNING" });
    const replay = await handleExtensionCompletion(request(payload), "req", execute);
    expect(replay.status).toBe(202);
    expect(replay.headers.get("Location")).toBe("/api/extensions/v1/transactions/txn");
    expect(replay.headers.get("Cache-Control")).toBe("private, no-store");
    mocks.admit.mockResolvedValueOnce({ kind: "conflict" });
    expect((await handleExtensionCompletion(request(payload), "req2", execute)).status).toBe(409);
    expect(execute).not.toHaveBeenCalled();
  });
  it("requires a positive safe daily budget for new provider work", async () => {
    mocks.admit.mockResolvedValue({ kind: "provider_unavailable" });
    for (const limit of [undefined, 0, -1, NaN, 1.5]) {
      const result = await handleExtensionCompletion(request(payload), "req", execute, limit);
      expect(result.status).toBe(503);
      expect(mocks.admit).toHaveBeenLastCalledWith(
        expect.objectContaining({ allowCreate: false, dailyLimit: undefined }),
      );
    }
    expect(mocks.start).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
  it("marks provider exceptions unknown and does not expose error content", async () => {
    mocks.admit.mockResolvedValue({ kind: "accepted", transactionId: "txn" });
    mocks.start.mockResolvedValue({ kind: "running", attemptId: "attempt" });
    execute.mockRejectedValue(new Error("private provider data"));
    mocks.finish.mockResolvedValue({ kind: "unknown", transactionId: "txn" });
    const result = await handleExtensionCompletion(request(payload), "req", execute, 1);
    expect(result.status).toBe(202);
    expect(await result.text()).not.toContain("private");
    expect(mocks.finish).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: { status: "UNKNOWN" } }),
    );
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("hides missing and cross-owner polling results", async () => {
    mocks.read.mockResolvedValue({ kind: "denied" });
    const result = await handleExtensionTransaction(
      new Request("https://example.org/txn", {
        headers: { Authorization: "Bearer " + token },
      }),
      "req",
      "txn",
    );
    expect(result.status).toBe(404);
    expect(await result.json()).toEqual({ error: "not_found", request_id: "req" });
  });
});
