import { describe, expect, it } from "vitest";

import { getRouteCourseId } from "~/lib/route-course";

describe("getRouteCourseId", () => {
  it("reads the course id off a course detail route's loader data", () => {
    expect(getRouteCourseId([{ data: { course: { id: "course-1" } } }])).toBe("course-1");
  });

  it("reads the course id off a chat route's transcript (#2351)", () => {
    expect(getRouteCourseId([{ data: { transcript: { chat: { courseId: "course-2" } } } }])).toBe(
      "course-2",
    );
  });

  it("prefers the course shape over the transcript shape when both match", () => {
    expect(
      getRouteCourseId([
        { data: { course: { id: "course-1" }, transcript: { chat: { courseId: "course-2" } } } },
      ]),
    ).toBe("course-1");
  });

  it("checks every matched route, not only the last one", () => {
    expect(getRouteCourseId([{ data: { course: { id: "course-1" } } }, { data: null }])).toBe(
      "course-1",
    );
  });

  it("returns null for a route with no course in its loader data", () => {
    expect(getRouteCourseId([{ data: { somethingElse: true } }])).toBeNull();
    expect(getRouteCourseId([{ data: null }])).toBeNull();
    expect(getRouteCourseId([])).toBeNull();
  });

  it("ignores a non-string or empty course id", () => {
    expect(getRouteCourseId([{ data: { course: { id: "" } } }])).toBeNull();
    expect(getRouteCourseId([{ data: { course: { id: 123 } } }])).toBeNull();
  });
});
