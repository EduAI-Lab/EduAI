import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/settings.js", () => ({
  config: {
    qmAiRateLimitWindowMs: 60_000,
    qmAiProviderCallLimit: 60,
  },
}));

const {
  qmAiProviderCallAdmission,
  reserveQmAiProviderCalls,
  resetQmAiAdmissionForTests,
  setQmAiProviderReservationLimitForTests,
  qmAiCallerKey,
} = await import("../../src/middleware/aiAdmission.js");

function reqFor(id) {
  return { user: { id } };
}

describe("QM AI provider reservation LRU eviction", () => {
  afterEach(() => {
    resetQmAiAdmissionForTests();
    setQmAiProviderReservationLimitForTests(10_000);
  });

  it("evicts the least-recently-refreshed identity, not a just-refreshed caller", () => {
    setQmAiProviderReservationLimitForTests(2);

    const a = reqFor("A");
    const b = reqFor("B");
    const c = reqFor("C");
    expect(qmAiCallerKey(a)).toBe("qm-ai:user:A");

    expect(reserveQmAiProviderCalls(a, 5)).toMatchObject({ ok: true, used: 5 });
    expect(reserveQmAiProviderCalls(b, 7)).toMatchObject({ ok: true, used: 7 });
    // Refresh A so insertion order is B (LRU), then A. Inserting C must evict B.
    expect(reserveQmAiProviderCalls(a, 3)).toMatchObject({ ok: true, used: 8 });
    expect(reserveQmAiProviderCalls(c, 2)).toMatchObject({ ok: true, used: 2 });

    const retainedA = reserveQmAiProviderCalls(a, 1);
    expect(retainedA.ok).toBe(true);
    expect(retainedA.used).toBe(9);
  });

  it("resets used to 0 for an evicted identity while retaining the live caller budget", () => {
    setQmAiProviderReservationLimitForTests(2);

    const a = reqFor("A");
    const b = reqFor("B");
    const c = reqFor("C");

    expect(reserveQmAiProviderCalls(a, 5)).toMatchObject({ ok: true, used: 5 });
    expect(reserveQmAiProviderCalls(b, 7)).toMatchObject({ ok: true, used: 7 });
    expect(reserveQmAiProviderCalls(a, 3)).toMatchObject({ ok: true, used: 8 });
    expect(reserveQmAiProviderCalls(c, 2)).toMatchObject({ ok: true, used: 2 });

    // Observe the retained identity first so inserting B again does not
    // immediately evict A at cap 2.
    const retainedA = reserveQmAiProviderCalls(a, 1);
    expect(retainedA.ok).toBe(true);
    expect(retainedA.used).toBeGreaterThan(0);
    expect(retainedA.used).toBe(9);

    const evictedB = reserveQmAiProviderCalls(b, 1);
    expect(evictedB.ok).toBe(true);
    expect(evictedB.used).toBe(1);
  });
});

describe("route-specific operation deadlines", () => {
  afterEach(() => {
    vi.useRealTimers();
    resetQmAiAdmissionForTests();
  });

  it.each([0, -1, NaN, Infinity, "240000"])(
    "falls back to the general deadline for an invalid route deadline %s",
    (deadlineMs) => {
      vi.useFakeTimers();
      const req = reqFor("invalid-deadline");
      qmAiProviderCallAdmission({ getDeadlineMs: () => deadlineMs })(
        req,
        { once: vi.fn() },
        vi.fn(),
      );
      expect(req.aiOperation.remainingMs()).toBe(90_000);
      req.aiOperation.dispose();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("cleans up the longer timer after an operation completes", async () => {
    vi.useFakeTimers();
    const req = reqFor("completed-generation");
    const callbacks = {};
    const res = {
      once: (event, callback) => {
        callbacks[event] = callback;
      },
      off: vi.fn(),
    };
    qmAiProviderCallAdmission({ getDeadlineMs: () => 240_000 })(req, res, vi.fn());
    callbacks.finish();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(240_000);
    expect(req.aiOperation.signal.aborted).toBe(false);
  });

  it("gives generation 240s while preserving the default 90s deadline", async () => {
    vi.useFakeTimers();
    const generation = reqFor("generation");
    const chat = reqFor("chat");
    const res = { once: vi.fn() };
    qmAiProviderCallAdmission({ getDeadlineMs: () => 240_000 })(generation, res, vi.fn());
    qmAiProviderCallAdmission()(chat, res, vi.fn());
    expect(generation.aiOperation.remainingMs()).toBe(240_000);
    expect(chat.aiOperation.remainingMs()).toBe(90_000);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(chat.aiOperation.signal.aborted).toBe(true);
    expect(generation.aiOperation.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(150_000);
    expect(generation.aiOperation.signal.aborted).toBe(true);
    generation.aiOperation.dispose();
    chat.aiOperation.dispose();
  });
});
