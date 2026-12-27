import { describe, expect, it, beforeEach } from "vitest";
import {
  admitWrittenGradeCall,
  MAX_GRADED_ATTEMPTS_PER_ACTIVITY,
  resetWrittenGradeAdmissionForTests,
} from "../../src/services/writtenGradeAdmission.js";

beforeEach(() => {
  resetWrittenGradeAdmissionForTests();
});

describe("admitWrittenGradeCall", () => {
  it("refuses another model call while one is still in flight", () => {
    const first = admitWrittenGradeCall({ userId: "student-1", gradedAttempts: 0, now: 1_000 });
    expect(first.ok).toBe(true);
    expect(
      admitWrittenGradeCall({ userId: "student-1", gradedAttempts: 0, now: 1_000 }),
    ).toMatchObject({ ok: false, code: "RATE_LIMITED", status: 429, retryAfter: 1 });
    first.release();
    expect(admitWrittenGradeCall({ userId: "student-1", gradedAttempts: 0, now: 1_000 }).ok).toBe(
      true,
    );
  });

  it("stops once the activity already has a full set of graded attempts", () => {
    expect(
      admitWrittenGradeCall({
        userId: "student-1",
        gradedAttempts: MAX_GRADED_ATTEMPTS_PER_ACTIVITY,
        now: 1_000,
      }),
    ).toMatchObject({ ok: false, code: "GRADE_ATTEMPTS_EXHAUSTED", status: 403 });
  });
});
