import type * as React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AIServiceIndicators } from "~/components/ai/ai-service-indicators";
import { PolicyProvider } from "~/components/policy/policy-gate";

/** The cloud chip only renders once an admin allows cloud providers (#2275). */
function renderWithCloud(ui: React.ReactElement) {
  return render(
    <PolicyProvider policies={{ "ai.cloudProvidersEnabled": true }}>{ui}</PolicyProvider>,
  );
}

const historyPayload = {
  windowHours: 72,
  bucketMinutes: 60,
  generatedAt: "2026-09-18T12:00:00.000Z",
  servers: [
    {
      key: "server-01",
      label: "Server 01",
      waiting: 0,
      cacheUsage: 0.4,
      models: [
        {
          key: "qwen-9b-01",
          label: "Qwen:9b-01",
          uptimePct: 100,
          buckets: [{ t: "2026-09-18T11:00:00.000Z", state: "operational" as const }],
        },
      ],
    },
  ],
};

describe("Core AIServiceIndicators", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: true,
        json: async () =>
          String(url).includes("/history")
            ? historyPayload
            : {
                cloud: { state: "operational" },
                ubc: { state: "operational" },
                checkedAt: "2026-09-18T11:59:00.000Z",
                stale: false,
              },
      })),
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it("gives students a one-line status with no history fetch or status link", async () => {
    render(<AIServiceIndicators />);

    fireEvent.click(await screen.findByRole("button", { name: /UBC-hosted AI/i }));

    expect(await screen.findByText("Operational: working normally.")).toBeInTheDocument();
    expect(screen.queryByText("Server 01")).toBeNull();
    expect(screen.queryByRole("link", { name: /view full status/i })).toBeNull();
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls;
    expect(calls.some(([url]) => String(url).includes("/history"))).toBe(false);
  });

  it("does not fetch history until the popover is opened", async () => {
    render(<AIServiceIndicators showDetails />);

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls;
    expect(calls.some(([url]) => String(url).includes("/history"))).toBe(false);
  });

  it("loads and renders history when the UBC chip is clicked", async () => {
    render(<AIServiceIndicators showDetails />);

    fireEvent.click(await screen.findByRole("button", { name: /UBC-hosted AI/i }));

    expect(await screen.findByText("Server 01")).toBeInTheDocument();
    expect(screen.getByText("Qwen:9b-01")).toBeInTheDocument();
  });

  it("requests history exactly once when the endpoint keeps rejecting", async () => {
    // Regression: the old `opened && history === null && !loading` guard
    // re-entered on every rejection, so an open popover over a persistent
    // 401/500 re-requested as fast as the server could answer.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/history")
          ? { ok: false, status: 401, json: async () => ({}) }
          : {
              ok: true,
              json: async () => ({
                cloud: { state: "operational" },
                ubc: { state: "operational" },
                checkedAt: "2026-09-18T11:59:00.000Z",
                stale: false,
              }),
            },
      ),
    );

    render(<AIServiceIndicators showDetails />);
    fireEvent.click(await screen.findByRole("button", { name: /UBC-hosted AI/i }));
    expect(await screen.findByText(/could not load status history/i)).toBeInTheDocument();

    // Several macrotask turns is plenty for a loop to show itself.
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));

    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls;
    expect(calls.filter(([url]) => String(url).includes("/history"))).toHaveLength(1);
  });

  it("does not fetch history when the cloud chip is clicked", async () => {
    renderWithCloud(<AIServiceIndicators showDetails />);

    fireEvent.click(await screen.findByRole("button", { name: /Managed cloud AI/i }));

    // Give any (incorrect) fetch a tick to fire before asserting its absence.
    await new Promise((resolve) => setTimeout(resolve, 0));
    const calls = (fetch as unknown as { mock: { calls: string[][] } }).mock.calls;
    expect(calls.some(([url]) => String(url).includes("/history"))).toBe(false);
  });

  it("offers a way through to the full status page", async () => {
    render(<AIServiceIndicators showDetails />);

    fireEvent.click(await screen.findByRole("button", { name: /UBC-hosted AI/i }));

    const link = await screen.findByRole("link", { name: /view full status/i });
    expect(link).toHaveAttribute("href", "/status");
  });

  it("shows the cloud chip while the status request is still pending", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    renderWithCloud(<AIServiceIndicators showDetails />);

    expect(await screen.findByRole("button", { name: /Managed cloud AI/i })).toBeInTheDocument();
  });

  it("hides the cloud chip while an admin has cloud providers off, the default (#2275)", async () => {
    render(<AIServiceIndicators showDetails />);

    await screen.findByRole("button", { name: /UBC-hosted AI/i });
    expect(screen.queryByRole("button", { name: /Managed cloud AI/i })).toBeNull();
  });

  it("hides the cloud chip when no cloud key is configured", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          cloud: { state: "outage", detail: "No cloud API key configured." },
          ubc: { state: "operational" },
          checkedAt: "2026-09-18T11:59:00.000Z",
          stale: false,
        }),
      })),
    );
    renderWithCloud(<AIServiceIndicators showDetails />);

    await screen.findByRole("button", { name: /UBC-hosted AI/i });
    expect(screen.queryByRole("button", { name: /Managed cloud AI/i })).toBeNull();
  });
});
