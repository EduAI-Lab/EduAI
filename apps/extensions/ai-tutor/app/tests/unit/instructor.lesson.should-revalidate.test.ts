/**
 * Closing the prefilled Add activity dialog drops `?bankQuestionId=`; that is
 * UI state the lesson loader never reads, so it must not refetch the lesson.
 */
import { describe, expect, it } from "vitest";
import { shouldRevalidate } from "~/routes/instructor.lesson";

type Args = Parameters<typeof shouldRevalidate>[0];
const check = (from: string, to: string, extra: Partial<Args> = {}) =>
  shouldRevalidate({
    currentUrl: new URL(`http://x${from}`),
    nextUrl: new URL(`http://x${to}`),
    defaultShouldRevalidate: true,
    ...extra,
  } as Args);

describe("instructor.lesson shouldRevalidate", () => {
  it("skips the refetch when only bankQuestionId is dropped", () => {
    expect(check("/instructor/lesson/1?bankQuestionId=q1", "/instructor/lesson/1")).toBe(false);
  });

  it("refetches for any other search change, another lesson, or a form submit", () => {
    expect(check("/instructor/lesson/1?bankQuestionId=q1", "/instructor/lesson/1?page=2")).toBe(
      true,
    );
    expect(check("/instructor/lesson/1?bankQuestionId=q1", "/instructor/lesson/2")).toBe(true);
    expect(
      check("/instructor/lesson/1?bankQuestionId=q1", "/instructor/lesson/1", {
        formMethod: "POST",
      }),
    ).toBe(true);
  });
});
