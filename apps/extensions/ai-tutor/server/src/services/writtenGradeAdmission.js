/**
 * Bounds model grading on POST /questions/:id/answer.
 *
 * A written submit with an expected answer calls Core and can hold a slot for the 45s
 * grade timeout. Two limits, checked before that call:
 * - per user, a short window plus one in-flight call, so retries don't pile up
 * - per activity, a cap on already-graded attempts, so yes/no feedback can't
 *   be probed without limit
 *
 * The activity cap counts stored attempts whose `isCorrect` is already set
 * (model grades, blanks, and staff marks). Pending reviews (`null`) do not.
 * Past that cap the submit is refused and not stored. The model is the grader,
 * so another attempt is not left in Needs grading for staff.
 *
 * The windows and the in-flight set live in this process. One AI Tutor server
 * shares the limit; several processes would each count on their own.
 */

const GRADE_WINDOW_MS = 60_000;
const GRADE_CALLS_PER_WINDOW = 5;
export const MAX_GRADED_ATTEMPTS_PER_ACTIVITY = 8;
const MAX_TRACKED_USERS = 10_000;

const windows = new Map();
const inFlight = new Set();

export function resetWrittenGradeAdmissionForTests() {
  windows.clear();
  inFlight.clear();
}

function pruneExpiredWindows(now) {
  for (const [userId, window] of windows) {
    if (now - window.startedAt >= GRADE_WINDOW_MS && !inFlight.has(userId)) {
      windows.delete(userId);
    }
  }
}

/**
 * @returns {{ ok: true, release: () => void } | { ok: false, code: string, status: number, retryAfter?: number }}
 */
export function admitWrittenGradeCall({ userId, gradedAttempts, now = Date.now() }) {
  if (!userId) {
    return { ok: false, code: "GRADE_UNAVAILABLE", status: 401 };
  }
  // Refused, not queued. Nothing is stored, and the model is not called.
  if (gradedAttempts >= MAX_GRADED_ATTEMPTS_PER_ACTIVITY) {
    return { ok: false, code: "GRADE_ATTEMPTS_EXHAUSTED", status: 403 };
  }
  if (inFlight.has(userId)) {
    return { ok: false, code: "RATE_LIMITED", status: 429, retryAfter: 1 };
  }

  if (!windows.has(userId) && windows.size >= MAX_TRACKED_USERS) {
    pruneExpiredWindows(now);
    if (windows.size >= MAX_TRACKED_USERS) {
      return { ok: false, code: "GRADE_UNAVAILABLE", status: 503 };
    }
  }

  const previous = windows.get(userId);
  const current =
    previous && now - previous.startedAt < GRADE_WINDOW_MS
      ? previous
      : { startedAt: now, attempts: 0 };

  if (current.attempts >= GRADE_CALLS_PER_WINDOW) {
    const retryAfter = Math.max(1, Math.ceil((GRADE_WINDOW_MS - (now - current.startedAt)) / 1000));
    return { ok: false, code: "RATE_LIMITED", status: 429, retryAfter };
  }

  current.attempts += 1;
  windows.set(userId, current);
  inFlight.add(userId);

  return {
    ok: true,
    release() {
      inFlight.delete(userId);
    },
  };
}
