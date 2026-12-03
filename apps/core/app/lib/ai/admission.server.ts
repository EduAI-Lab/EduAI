/**
 * Process-local FIFO admission for interactive local-GPU chat (vLLM / Ollama).
 *
 * Two lanes share the slots (#2113): "chat" (course chat, help assistant) and
 * "extension" (`/api/completion`: Question Maker, AI Tutor, API keys). Extension
 * traffic can never hold the reserved chat slots, and a freed slot goes to a
 * waiting chat request before a waiting extension request.
 *
 * Env:
 *   AI_MAX_INFLIGHT           max concurrent LLM slots (default 8; 0 = disabled)
 *   AI_CHAT_RESERVED_SLOTS    slots only the chat lane may use (default 2); the
 *                             extension lane always keeps at least one slot
 *   AI_ADMISSION_WAIT_MS      max wait for a slot, either lane (default 15000)
 *   AI_ADMISSION_MAX_HOLD_MS  longest one request may hold a slot before it is
 *                             reclaimed (default 600000; 0 = no limit) (#2009)
 *   AI_REQUEST_TIMEOUT_MS     deadline for one completion request (default 300000)
 */

import { parseEnvInt } from "~/lib/auth/rate-limit.server";

export class AdmissionTimeoutError extends Error {
  constructor(message = "AI admission queue timed out") {
    super(message);
    this.name = "AdmissionTimeoutError";
  }
}

type Waiter = {
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  /** Remove abort listener when admitted, timed out, or aborted. */
  cleanup?: () => void;
};

export type AdmissionLane = "chat" | "extension";

let inflight = 0;
let extensionInflight = 0;
const chatWaiters: Waiter[] = [];
const extensionWaiters: Waiter[] = [];

function maxInflight(): number {
  return parseEnvInt(process.env.AI_MAX_INFLIGHT, 8);
}

function chatReservedSlots(): number {
  return Math.max(0, Math.floor(parseEnvInt(process.env.AI_CHAT_RESERVED_SLOTS, 2)));
}

/** Slots the extension lane may hold at once: the rest after the chat reserve, at least one. */
function extensionMaxInflight(max: number): number {
  return Math.max(1, max - chatReservedSlots());
}

function waitersFor(lane: AdmissionLane): Waiter[] {
  return lane === "chat" ? chatWaiters : extensionWaiters;
}

function hasFreeSlot(lane: AdmissionLane, max: number): boolean {
  if (inflight >= max) return false;
  return lane === "chat" || extensionInflight < extensionMaxInflight(max);
}

function waitMs(): number {
  return parseEnvInt(process.env.AI_ADMISSION_WAIT_MS, 15_000);
}

function maxHoldMs(): number {
  return parseEnvInt(process.env.AI_ADMISSION_MAX_HOLD_MS, 600_000);
}

/**
 * Deadline for one local-model completion request (#2009). Past it the request
 * is aborted, so a call that never ends cannot keep its slot.
 */
export function aiRequestTimeoutMs(): number {
  return parseEnvInt(process.env.AI_REQUEST_TIMEOUT_MS, 300_000);
}

function abortError(): Error {
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

/**
 * The admission wait window in seconds, as an advisory retry delay.
 *
 * A caller that just timed out waited the whole window and lost, so the window
 * is the natural timescale to suggest. `jitterRatio` spreads the suggestion
 * across [base, base + floor(base * jitterRatio)] — with a classful 25 clients hitting
 * a gate of 8, a fixed delay would simply re-synchronize the same stampede one
 * window later (#1804).
 */
export function admissionRetryAfterSeconds(
  jitterRatio = 0.5,
  random: () => number = Math.random,
): number {
  const base = Math.max(1, Math.ceil(waitMs() / 1000));
  const maxJitter = Math.floor(base * jitterRatio);
  return base + Math.floor(random() * (maxJitter + 1));
}

/**
 * The single 503 for a lost admission race, shared by `/api/chat` and
 * `/api/completion` so the two cannot drift apart. Carries `Retry-After`:
 * without it a client has nothing to back off against and retries straight
 * back into the queue, which is what turned one busy moment into six
 * consecutive 503s over 138s in the COSC 301 pilot report.
 */
export function admissionTimeoutResponse(): Response {
  const retryAfter = admissionRetryAfterSeconds();
  return new Response(
    JSON.stringify({
      error: "Server busy — too many concurrent AI requests. Try again shortly.",
      code: "AI_ADMISSION_TIMEOUT",
      retryAfter,
    }),
    {
      status: 503,
      headers: {
        "Content-Type": "application/json",
        "Retry-After": String(retryAfter),
      },
    },
  );
}

/** Unit tests / process reset. */
export function resetAiAdmission(): void {
  for (const queue of [chatWaiters, extensionWaiters]) {
    while (queue.length > 0) {
      const w = queue.shift()!;
      clearTimeout(w.timer);
      w.cleanup?.();
      w.reject(new Error("admission reset"));
    }
  }
  inflight = 0;
  extensionInflight = 0;
}

/** A snapshot of the admission gate: what is running, what is waiting, the cap. */
export type AiAdmissionStats = {
  inflight: number;
  queued: number;
  max: number;
  extensionInflight: number;
  extensionQueued: number;
  extensionMax: number;
};

export function getAiAdmissionStats(): AiAdmissionStats {
  const max = maxInflight();
  return {
    inflight,
    queued: chatWaiters.length + extensionWaiters.length,
    max,
    extensionInflight,
    extensionQueued: extensionWaiters.length,
    extensionMax: extensionMaxInflight(max),
  };
}

function takeSlot(lane: AdmissionLane): () => void {
  inflight += 1;
  if (lane === "extension") extensionInflight += 1;
  return holdSlot(lane);
}

/** Hand free slots to waiters, chat first. */
function admitWaiters(): void {
  const max = maxInflight();
  for (const lane of ["chat", "extension"] as const) {
    const queue = waitersFor(lane);
    while (queue.length > 0 && hasFreeSlot(lane, max)) {
      const next = queue.shift()!;
      clearTimeout(next.timer);
      next.cleanup?.();
      next.resolve(takeSlot(lane));
    }
  }
}

function releaseSlot(lane: AdmissionLane): void {
  inflight = Math.max(0, inflight - 1);
  if (lane === "extension") extensionInflight = Math.max(0, extensionInflight - 1);
  admitWaiters();
}

/**
 * The release function for one granted slot. Releasing twice is a no-op, and a
 * slot held past AI_ADMISSION_MAX_HOLD_MS is reclaimed with a warning (#2009):
 * a request that never ends, through a bug like the one that leaked every slot
 * on prod, then costs one slot for a while instead of the gate until a restart.
 */
function holdSlot(lane: AdmissionLane): () => void {
  let released = false;
  const limit = maxHoldMs();
  const timer =
    limit > 0
      ? setTimeout(() => {
          if (released) return;
          released = true;
          console.warn("[ai-admission] reclaimed a slot held longer than the limit", {
            maxHoldMs: limit,
            lane,
            ...getAiAdmissionStats(),
          });
          releaseSlot(lane);
        }, limit)
      : undefined;
  timer?.unref?.();
  return () => {
    if (released) return;
    released = true;
    if (timer) clearTimeout(timer);
    releaseSlot(lane);
  };
}

/**
 * Acquire one LLM slot. Returns a release function that must run when the
 * stream ends, the client aborts, or the request errors.
 * When AI_MAX_INFLIGHT is 0, returns a no-op release immediately.
 *
 * Pass `signal` (typically `request.signal`) so disconnected clients are
 * removed from the FIFO queue and cannot later consume a slot. `lane` picks the
 * chat or extension share of the gate (#2113).
 */
export async function acquireAiAdmission(
  signal?: AbortSignal,
  lane: AdmissionLane = "chat",
): Promise<{
  release: () => void;
  waitedMs: number;
}> {
  const max = maxInflight();
  if (max <= 0) {
    return { release: () => {}, waitedMs: 0 };
  }

  if (signal?.aborted) {
    throw abortError();
  }

  const started = Date.now();
  const waiters = waitersFor(lane);
  if (waiters.length === 0 && hasFreeSlot(lane, max)) {
    return { release: takeSlot(lane), waitedMs: 0 };
  }

  const timeout = waitMs();
  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      resolve: (release) => {
        waiter.cleanup?.();
        resolve({ release, waitedMs: Date.now() - started });
      },
      reject: (err) => {
        waiter.cleanup?.();
        reject(err);
      },
      timer: setTimeout(() => {
        const idx = waiters.indexOf(waiter);
        if (idx >= 0) waiters.splice(idx, 1);
        waiter.cleanup?.();
        // These used to be silent; a full gate with nothing running is a leak (#2009).
        console.warn("[ai-admission] request turned away: no slot freed in time", {
          waitedMs: timeout,
          lane,
          ...getAiAdmissionStats(),
        });
        reject(new AdmissionTimeoutError());
      }, timeout),
    };

    if (signal) {
      const onAbort = () => {
        const idx = waiters.indexOf(waiter);
        if (idx >= 0) waiters.splice(idx, 1);
        clearTimeout(waiter.timer);
        waiter.cleanup?.();
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      waiter.cleanup = () => {
        signal.removeEventListener("abort", onAbort);
        waiter.cleanup = undefined;
      };
    }

    waiters.push(waiter);
  });
}

/**
 * Pipe a streaming Response and invoke `release` when the body ends, errors, or cancels.
 * Cancels the upstream reader before releasing the admission slot so abandoned
 * provider generation does not keep running after the client disconnects.
 * For non-streaming / empty-body responses, releases immediately.
 */
export function withAdmissionRelease(
  response: Response,
  release: (() => void) | null | undefined,
  signal?: AbortSignal,
): Response {
  if (!release) return response;
  if (!response.body) {
    release();
    return response;
  }

  let released = false;
  let onAbort: (() => void) | undefined;
  const releaseOnce = () => {
    if (released) return;
    released = true;
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    release();
  };

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const reader = response.body.getReader();

  // A client-side stop aborts the route request, but a framework/proxy is not
  // required to cancel the Response body's reader. Tie that abort directly to
  // the upstream stream so a stalled transport cannot strand an admission
  // slot and block every later local-model request.
  onAbort = () => {
    void reader
      .cancel()
      .catch(() => {})
      .finally(releaseOnce);
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  void (async () => {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        await writer.write(value);
      }
      await writer.close();
    } catch (err) {
      try {
        await writer.abort(err);
      } catch {
        /* ignore */
      }
    } finally {
      // Propagate downstream cancel/error to the upstream provider stream
      // before freeing the admission slot for the next waiter.
      try {
        await reader.cancel();
      } catch {
        /* ignore */
      }
      releaseOnce();
    }
  })();

  return new Response(readable, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
