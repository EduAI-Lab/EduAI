import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AIServiceIndicators } from "@/components/eduai/AIServiceIndicators";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ content, children }: { content: string; children: React.ReactNode }) => (
    <div>
      {content}
      {children}
    </div>
  ),
}));
afterEach(cleanup);

it("uses neutral fallback wording when a failed probe supplies no message", () => {
  render(<AIServiceIndicators status="error" />);
  expect(
    screen.getByText("AI connection check was unsuccessful. Try again shortly."),
  ).toBeInTheDocument();
  expect(screen.queryByText(/VPN|unavailable/i)).not.toBeInTheDocument();
});

it("prefers a current operational fleet to a failed probe", () => {
  render(
    <AIServiceIndicators
      status="error"
      fleetStatus={{ ubc: { state: "operational" }, cloud: { state: "unknown" }, stale: false }}
    />,
  );
  expect(screen.getByText("UBC-hosted AI · Online")).toBeInTheDocument();
  expect(
    screen.getByLabelText("UBC-hosted AI status").querySelector("span[aria-hidden]"),
  ).toHaveClass("bg-emerald-500");
});

it("refreshes the shared fleet snapshot when the chip is clicked", () => {
  const refresh = vi.fn();
  const onRefresh = vi.fn();
  render(
    <AIServiceIndicators
      status="error"
      onRefresh={onRefresh}
      fleetStatus={{
        ubc: { state: "operational" },
        cloud: { state: "unknown" },
        stale: false,
        refresh,
      }}
    />,
  );
  fireEvent.click(screen.getByLabelText("UBC-hosted AI status"));
  expect(refresh).toHaveBeenCalledOnce();
  expect(onRefresh).toHaveBeenCalledOnce();
});
