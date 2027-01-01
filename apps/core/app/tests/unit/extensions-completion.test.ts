/** Exercise the provider boundary without sending an extension request off-host. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeExtensionCompletion } from "../../lib/extensions-v1/completion.server";

const flow = vi.hoisted(() => ({
  verifyKey: vi.fn(),
  admitCompletion: vi.fn(),
  startCompletion: vi.fn(),
  finishCompletion: vi.fn(),
  grant: vi.fn(),
}));
vi.mock("../../lib/extensions-v1/keys.server", () => ({ verifyKey: flow.verifyKey }));
vi.mock("../../lib/extensions-v1/authorization.server", () => ({
  createExtensionAuthorization: () => ({ grant: flow.grant }),
}));
vi.mock("../../lib/extensions-v1/transactions.server", () => flow);

const auth = { keyId: "key", secret: "test-only", token: "opaque" };
const request = { resource_id: "course", prompt: "Explain inertia" };
const provider = vi.fn(async () => ({ status: "SUCCEEDED" as const, text: "answer", usage: 2 }));
const run = () => executeExtensionCompletion(auth, "request_0001", request, provider);

describe("extension completion boundary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    flow.verifyKey.mockResolvedValue({ key_id: "key" });
    flow.admitCompletion.mockResolvedValue({ kind: "accepted", transactionId: "txn" });
    flow.startCompletion.mockResolvedValue({ kind: "running", attemptId: "attempt" });
    flow.finishCompletion.mockResolvedValue({ kind: "succeeded" });
  });

  it("passes only the frozen request and durable reference to the provider", async () => {
    expect(await run()).toEqual({ kind: "succeeded", text: "answer" });
    expect(provider).toHaveBeenCalledWith(request, "txn");
    expect(flow.verifyKey).toHaveBeenCalledWith("key", "test-only");
    expect(flow.finishCompletion).toHaveBeenCalledWith({
      keyId: "key",
      token: "opaque",
      guard: flow.grant,
      transactionId: "txn",
      attemptId: "attempt",
      outcome: { status: "SUCCEEDED", usage: 2 },
    });
  });

  it("rejects invalid credentials or caller-supplied identity before admission", async () => {
    flow.verifyKey.mockResolvedValueOnce(null);
    await expect(run()).rejects.toThrow("invalid_token");
    const forged = { ...request, actor_id: "other" };
    await expect(
      executeExtensionCompletion(auth, "request_0001", forged, provider),
    ).rejects.toThrow("invalid_request");
    expect(flow.admitCompletion).not.toHaveBeenCalled();
  });

  it.each(["denied", "quota", "replayed", "conflict"])("does not dispatch on %s", async (kind) => {
    flow.admitCompletion.mockResolvedValueOnce({ kind });
    expect(await run()).toEqual({ kind });
    expect(flow.startCompletion).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });

  it("withholds results after a permission change", async () => {
    flow.finishCompletion.mockResolvedValueOnce({ kind: "denied" });
    expect(await run()).toEqual({ kind: "denied" });
    expect(provider).toHaveBeenCalledOnce();
  });

  it("cancels before execution if a queued grant is withdrawn", async () => {
    flow.startCompletion.mockResolvedValueOnce({ kind: "denied" });
    expect(await run()).toEqual({ kind: "denied" });
    expect(provider).not.toHaveBeenCalled();
  });

  it("does not release output with invalid provider usage", async () => {
    provider.mockResolvedValueOnce({ status: "SUCCEEDED", text: "private", usage: -1 });
    flow.finishCompletion.mockResolvedValueOnce({ kind: "unknown" });
    expect(await run()).toEqual({ kind: "unknown" });
    expect(flow.finishCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: { status: "UNKNOWN" },
      }),
    );
  });

  it("records uncertain outcomes without propagating provider error details", async () => {
    provider.mockRejectedValueOnce(new Error("private detail"));
    flow.finishCompletion.mockResolvedValueOnce({ kind: "unknown" });
    expect(await run()).toEqual({ kind: "unknown" });
    expect(flow.finishCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        outcome: { status: "UNKNOWN" },
      }),
    );
  });
});
