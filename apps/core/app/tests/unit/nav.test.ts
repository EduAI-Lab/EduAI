import { describe, it, expect } from "vitest";
import { getNavForUser, getNavSecondaryForUser } from "~/lib/rbac/nav";
import type { NavGroupItem } from "~/lib/rbac/types";

describe("nav — chatbot placement (#835)", () => {
  it("does not include chat in the main nav for STUDENT", () => {
    const nav = getNavForUser({ role: "STUDENT" } as never);
    expect(nav.find((item) => item.key === "chat")).toBeUndefined();
  });

  it("does not include chat in the main nav for ADMIN", () => {
    const nav = getNavForUser({ role: "ADMIN" } as never);
    expect(nav.find((item) => item.key === "chat")).toBeUndefined();
  });

  it("includes chat as the first secondary nav item for STUDENT", () => {
    const secondary = getNavSecondaryForUser({ role: "STUDENT" } as never);
    expect(secondary[0]).toEqual({ key: "chat", title: "Ask AI", url: "/chat" });
  });

  it("includes chat as the first secondary nav item for ADMIN, ahead of Admin Chatbot", () => {
    const secondary = getNavSecondaryForUser({ role: "ADMIN" } as never);
    expect(secondary[0].key).toBe("chat");
    expect(secondary.find((item) => item.key === "admin-chat")).toBeDefined();
  });

  it("includes Course Assistant for a platform INSTRUCTOR the route admits", () => {
    const secondary = getNavSecondaryForUser({ role: "INSTRUCTOR", canUseCourseAssistant: true });
    expect(secondary.find((item) => item.key === "instructor-chat")).toBeDefined();
  });

  // #1745: the route redirects these callers to /dashboard, so the link must not show.
  it("omits Course Assistant for a platform INSTRUCTOR with no published course (#1745)", () => {
    const secondary = getNavSecondaryForUser({ role: "INSTRUCTOR" });
    expect(secondary.find((item) => item.key === "instructor-chat")).toBeUndefined();
  });

  it("omits Course Assistant for a plain STUDENT with no instructor enrollment", () => {
    const secondary = getNavSecondaryForUser({ role: "STUDENT" });
    expect(secondary.find((item) => item.key === "instructor-chat")).toBeUndefined();
  });

  it("includes Course Assistant for a non-INSTRUCTOR platform role the route admits (#1666 review)", () => {
    const secondary = getNavSecondaryForUser({ role: "STUDENT", canUseCourseAssistant: true });
    expect(secondary.find((item) => item.key === "instructor-chat")).toBeDefined();
  });
});

describe("getNavForUser — ADMIN role", () => {
  it("wraps the 9 admin items into a NavGroupItem", () => {
    const result = getNavForUser({ role: "ADMIN" });
    const group = result.find((item): item is NavGroupItem => "children" in item);
    expect(group).toBeDefined();
    expect(group!.key).toBe("admin-group");
    expect(group!.title).toBe("Admin");
    expect(group!.children).toHaveLength(9);
  });

  it("includes all expected admin keys in the group children", () => {
    const result = getNavForUser({ role: "ADMIN" });
    const group = result.find((item): item is NavGroupItem => "children" in item)!;
    const keys = group.children.map((c) => c.key);
    expect(keys).toEqual([
      "admin-users",
      "admin-ai",
      "admin-bugs",
      "admin-invites",
      "admin-cron",
      "admin-logs",
      "admin-extensions",
      "admin-api-access",
      "admin-settings",
    ]);
  });

  it("returns no groups for INSTRUCTOR role", () => {
    const result = getNavForUser({ role: "INSTRUCTOR" });
    expect(result.every((item) => !("children" in item))).toBe(true);
  });

  it("returns no groups for STUDENT role", () => {
    const result = getNavForUser({ role: "STUDENT" });
    expect(result.every((item) => !("children" in item))).toBe(true);
  });

  it("returns no groups for UNIT_ADMIN role", () => {
    const result = getNavForUser({ role: "UNIT_ADMIN" });
    expect(result.every((item) => !("children" in item))).toBe(true);
  });
});

describe("getNavForUser — core nav items", () => {
  it("always includes dashboard and courses for ADMIN", () => {
    const result = getNavForUser({ role: "ADMIN" });
    const keys = result.filter((item) => !("children" in item)).map((item) => item.key);
    expect(keys).toContain("dashboard");
    expect(keys).toContain("courses");
    expect(keys).not.toContain("chat");
  });
});
