/** The mode belongs to the root, not to any particular course, chat, or settings screen. */
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import App, { ErrorBoundary } from "~/root";

const wrapper = vi.hoisted(
  () =>
    ({ children }: { children?: ReactNode }) =>
      children,
);
vi.mock("~/components/assistive/ui-preferences-provider", () => ({
  UiPreferencesProvider: wrapper,
}));
vi.mock("~/components/assistive/assistive-ui-provider", () => ({ AssistiveUiProvider: wrapper }));
vi.mock("~/components/policy/policy-gate", () => ({ PolicyProvider: wrapper }));
vi.mock("~/contexts/bug-report-capture", () => ({ BugReportCaptureProvider: wrapper }));
vi.mock("~/components/tour/core-tour-provider", () => ({ CoreTourProvider: wrapper }));
vi.mock("@eduai/ui/theme-sync-initializer", () => ({ ThemeSyncInitializer: () => null }));
vi.mock("~/lib/auth/server", () => ({ auth: {} }));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  Outlet: () => <main>Matched route</main>,
}));

describe("root preview markers", () => {
  const loaderData = { studentPreview: { courseId: "a/b", courseName: "Algebra" } };
  it("marks any matched route and removes both markers on returning to an ordinary session", () => {
    const props = { loaderData } as Parameters<typeof App>[0];
    const { rerender } = render(<App {...props} />);
    expect(screen.getByRole("main")).toHaveTextContent("Matched route");
    expect(screen.getByRole("complementary", { name: "Student preview mode" })).toHaveTextContent(
      "Student view · Algebra",
    );
    expect(screen.getByRole("link", { name: "Exit preview" })).toHaveAttribute(
      "href",
      "/student-preview/a%2Fb",
    );
    expect(document.title).toBe("Student view · Algebra | EduAI");
    rerender(<App {...props} loaderData={{ ...props.loaderData, studentPreview: null }} />);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.title).not.toContain("Student view");
  });
  it("keeps the exit link and tab marker when a child error reaches the root", () => {
    render(
      <ErrorBoundary
        error={new Error("child failed")}
        params={{}}
        loaderData={loaderData as Parameters<typeof App>[0]["loaderData"]}
      />,
    );
    expect(screen.getByRole("main")).toHaveTextContent("Oops!");
    expect(screen.getByRole("link", { name: "Exit preview" })).toBeVisible();
    expect(document.title).toBe("Student view · Algebra | EduAI");
  });
  it("refetches a stale Core tab on a sibling switch, not on unrelated storage changes", () => {
    const navigate = vi.spyOn(window.location, "replace").mockImplementation(() => {});
    try {
      const props = { loaderData } as Parameters<typeof App>[0];
      const { unmount } = render(<App {...props} />);
      expect(localStorage.getItem("eduai:core:student-view")).toBe("active");
      window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: null }));
      expect(navigate).not.toHaveBeenCalled();
      window.dispatchEvent(
        new StorageEvent("storage", { key: "eduai:core:student-view", newValue: null }),
      );
      expect(navigate).toHaveBeenCalledWith(window.location.href);
      unmount();
      window.dispatchEvent(
        new StorageEvent("storage", { key: "eduai:core:student-view", newValue: null }),
      );
      expect(navigate).toHaveBeenCalledTimes(1);
    } finally {
      navigate.mockRestore();
      localStorage.removeItem("eduai:core:student-view");
    }
  });
});
