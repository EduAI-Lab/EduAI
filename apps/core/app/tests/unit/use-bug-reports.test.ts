/**
 * Unit tests for the admin bug-reports list hook.
 *
 * Covers: the initial fetch (page-limit param, row normalization via
 * `normalizeAdminBugReportRow`, `total`), the error branch (both an API error
 * response and a thrown/non-Error rejection), manual `refresh()`,
 * `loadReportDetail`, `updateReportStatus` (including the UI→Core status
 * enum mapping), and archiving (#2210).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useBugReports } from "~/hooks/api/use-bug-reports";
import type { ParsedJsonBody } from "../helpers/route-fixtures";

const rawReport = {
  id: "bug-1",
  description: "Button does nothing",
  bugType: "FEATURE_NOT_WORKING",
  status: "UNHANDLED",
  isAnonymous: false,
  userId: "user-1",
  userName: "Ada Lovelace",
  userEmail: "ada@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
};

function jsonResponse(body: ParsedJsonBody, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

let mockFetch: ReturnType<typeof vi.fn>;

const archivedReport = { ...rawReport, id: "bug-2", archivedAt: "2026-02-01T00:00:00.000Z" };

beforeEach(() => {
  // The hook fetches the active and archived pages separately.
  mockFetch = vi.fn((url: string) =>
    Promise.resolve(
      String(url).includes("archived=true")
        ? jsonResponse({ reports: [archivedReport], total: 3 })
        : jsonResponse({ reports: [rawReport], total: 1 }),
    ),
  );
  vi.stubGlobal("fetch", mockFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useBugReports", () => {
  it("fetches active and archived pages at the server-max limit and normalizes rows", async () => {
    const { result } = renderHook(() => useBugReports());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(mockFetch.mock.calls.map(([url]) => String(url))).toEqual([
      "/api/admin/bug-reports?limit=200&archived=false",
      "/api/admin/bug-reports?limit=200&archived=true",
    ]);
    expect(result.current.reports).toHaveLength(2);
    expect(result.current.reports[0]).toMatchObject({
      id: "bug-1",
      status: "unhandled",
      reporterName: "Ada Lovelace",
      reporterEmail: "ada@example.com",
      archivedAt: null,
    });
    expect(result.current.reports[1]).toMatchObject({
      id: "bug-2",
      archivedAt: "2026-02-01T00:00:00.000Z",
    });
    expect(result.current.total).toBe(4);
    expect(result.current.error).toBeNull();
  });

  it("defaults total to null when the server omits it", async () => {
    mockFetch.mockImplementation(() => Promise.resolve(jsonResponse({ reports: [] })));

    const { result } = renderHook(() => useBugReports());

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.total).toBeNull();
    expect(result.current.reports).toEqual([]);
  });

  it("surfaces the server error message and logs it, on a failed fetch", async () => {
    mockFetch.mockImplementation(() =>
      Promise.resolve(new Response("service unavailable", { status: 503 })),
    );

    const { result } = renderHook(() => useBugReports());

    await waitFor(() => expect(result.current.error).toBe("service unavailable"));
    expect(result.current.isLoading).toBe(false);
    expect(console.error).toHaveBeenCalled();
  });

  it("falls back to a generic message when the thrown value is not an Error", async () => {
    mockFetch.mockImplementation(() => Promise.reject("connection reset"));

    const { result } = renderHook(() => useBugReports());

    await waitFor(() => expect(result.current.error).toBe("Failed to fetch bug reports"));
  });

  it("is loading true synchronously on mount, then false once resolved", async () => {
    const { result } = renderHook(() => useBugReports());

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));
  });

  it("refresh() re-fetches and clears a previous error", async () => {
    mockFetch.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.error).toBe("boom"));

    mockFetch.mockResolvedValueOnce(jsonResponse({ reports: [rawReport], total: 1 }));
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.error).toBeNull();
    expect(result.current.reports).toHaveLength(2);
    expect(mockFetch).toHaveBeenCalledTimes(4);
  });

  it("loadReportDetail fetches and normalizes a single report", async () => {
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    mockFetch.mockResolvedValueOnce(jsonResponse(rawReport));

    let detail: unknown;
    await act(async () => {
      detail = await result.current.loadReportDetail("bug-1");
    });

    expect(String(mockFetch.mock.calls[2][0])).toBe("/api/admin/bug-reports/bug-1");
    expect(detail).toMatchObject({ id: "bug-1", status: "unhandled" });
  });

  it("updateReportStatus PATCHes the Core enum form and returns the new status", async () => {
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));

    let updateResult: unknown;
    await act(async () => {
      updateResult = await result.current.updateReportStatus("bug-1", "in progress");
    });

    const [url, init] = mockFetch.mock.calls[2];
    expect(String(url)).toBe("/api/admin/bug-reports/bug-1");
    expect((init as RequestInit).method).toBe("PATCH");
    expect((init as RequestInit).body).toBe(JSON.stringify({ status: "IN_PROGRESS" }));
    expect(updateResult).toMatchObject({ status: "in progress" });
  });

  it("updateReportStatus rejects when the PATCH fails", async () => {
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    mockFetch.mockResolvedValueOnce(new Response("forbidden", { status: 403 }));

    await expect(result.current.updateReportStatus("bug-1", "resolved")).rejects.toThrow(
      "forbidden",
    );
  });

  it("setReportArchived PATCHes the archive flag and returns archivedAt", async () => {
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ id: "bug-1", archivedAt: "2026-03-01T00:00:00.000Z" }),
    );

    let updated: unknown;
    await act(async () => {
      updated = await result.current.setReportArchived("bug-1", true);
    });

    const [url, init] = mockFetch.mock.calls[2];
    expect(String(url)).toBe("/api/admin/bug-reports/bug-1");
    expect((init as RequestInit).method).toBe("PATCH");
    expect((init as RequestInit).body).toBe(JSON.stringify({ archived: true }));
    expect(updated).toEqual({ archivedAt: "2026-03-01T00:00:00.000Z" });
  });

  it("archiveResolvedReports POSTs to the collection and returns the archived ids", async () => {
    const { result } = renderHook(() => useBugReports());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const payload = { ids: ["bug-1"], archivedAt: "2026-03-01T00:00:00.000Z" };
    mockFetch.mockResolvedValueOnce(jsonResponse(payload));

    let archived: unknown;
    await act(async () => {
      archived = await result.current.archiveResolvedReports();
    });

    const [url, init] = mockFetch.mock.calls[2];
    expect(String(url)).toBe("/api/admin/bug-reports");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).body).toBe(JSON.stringify({ archiveResolved: true }));
    expect(archived).toEqual(payload);
  });
});
