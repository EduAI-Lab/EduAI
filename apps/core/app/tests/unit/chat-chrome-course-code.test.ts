import { describe, expect, it } from "vitest";

import { resolveChromeCourseCode, retainBreadcrumbCourseCode } from "~/components/chat/chat-chrome";

describe("resolveChromeCourseCode", () => {
  it("shows the course the open chat actually has", () => {
    expect(
      resolveChromeCourseCode({
        selectedCourseCode: "MATH 200",
        previousCourseCode: "COSC 101",
        pending: false,
      }),
    ).toBe("MATH 200");
  });

  it("holds the previous course while the next one is still unresolved", () => {
    expect(
      resolveChromeCourseCode({
        selectedCourseCode: null,
        previousCourseCode: "COSC 101",
        pending: true,
      }),
    ).toBe("COSC 101");
  });

  it("clears once a new or global chat has settled with no course", () => {
    expect(
      resolveChromeCourseCode({
        selectedCourseCode: null,
        previousCourseCode: "COSC 101",
        pending: false,
      }),
    ).toBeNull();
  });
});

describe("retainBreadcrumbCourseCode", () => {
  it("keeps the last code until a chat has reported", () => {
    expect(retainBreadcrumbCourseCode(undefined, "COSC 101")).toBe("COSC 101");
  });

  it("clears when the open chat reports that it has no course", () => {
    expect(retainBreadcrumbCourseCode(null, "COSC 101")).toBeNull();
  });

  it("shows the course the open chat reported", () => {
    expect(retainBreadcrumbCourseCode("MATH 200", "COSC 101")).toBe("MATH 200");
  });
});
