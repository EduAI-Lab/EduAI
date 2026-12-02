import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("html2canvas-pro", () => ({
  default: vi.fn(async () => ({ toDataURL: () => "data:image/jpeg;base64,xyz" })),
}));

import html2canvas from "html2canvas-pro";
import {
  dropScrollLockGutter,
  encodeScreenshot,
  freezeAnimations,
  isBugReportChrome,
  useBugReportCapture,
} from "../bug-report-capture";

describe("useBugReportCapture", () => {
  const realFetch = window.fetch;
  let fetchStub: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchStub = vi.fn(async () => new Response(null, { status: 204 }));
    window.fetch = fetchStub as typeof window.fetch;
  });

  afterEach(() => {
    window.fetch = realFetch;
    vi.clearAllMocks();
  });

  it("restores the exact original console.log and fetch on unmount", () => {
    const origLog = console.log;
    const origFetch = window.fetch;
    const { unmount } = renderHook(() => useBugReportCapture());
    expect(console.log).not.toBe(origLog);
    expect(window.fetch).not.toBe(origFetch);
    unmount();
    expect(console.log).toBe(origLog);
    expect(window.fetch).toBe(origFetch);
  });

  it("buffers console entries and returns them as JSON", () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    console.warn("boom", { a: 1 });
    const logs = JSON.parse(result.current.getCapturedData().consoleLogs);
    expect(logs.at(-1)).toMatchObject({ level: "warn", message: 'boom {"a":1}' });
    unmount();
  });

  it("keeps an Error's message and stack", () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    const err = new Error("kaput");
    console.error(err);
    const logs = JSON.parse(result.current.getCapturedData().consoleLogs);
    expect(logs.at(-1)).toMatchObject({ level: "error", message: "kaput", stack: err.stack });
    unmount();
  });

  it("caps the console buffer at 200 entries, dropping the oldest", () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    for (let i = 0; i < 205; i++) console.log(`entry ${i}`);
    const logs = JSON.parse(result.current.getCapturedData().consoleLogs);
    expect(logs).toHaveLength(200);
    expect(logs[0].message).toBe("entry 5");
    unmount();
  });

  it("records fetch calls, taking the method from a Request when init has none", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await window.fetch(new Request("http://localhost/api/x", { method: "DELETE" }));
    const [entry] = JSON.parse(result.current.getCapturedData().networkLogs);
    expect(entry).toMatchObject({ method: "DELETE", url: "http://localhost/api/x", status: 204 });
    unmount();
  });

  it("still records a network entry when the underlying fetch rejects", async () => {
    fetchStub.mockRejectedValueOnce(new TypeError("offline"));
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await expect(window.fetch("/api/y")).rejects.toThrow("offline");
    const [entry] = JSON.parse(result.current.getCapturedData().networkLogs);
    expect(entry).toMatchObject({ method: "GET", url: "/api/y", status: null });
    unmount();
  });

  it("caps the network buffer at 100 entries", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    for (let i = 0; i < 103; i++) await window.fetch(`/api/${i}`);
    const logs = JSON.parse(result.current.getCapturedData().networkLogs);
    expect(logs).toHaveLength(100);
    expect(logs[0].url).toBe("/api/3");
    unmount();
  });

  it("does not patch anything when disabled", () => {
    const origLog = console.log;
    const origFetch = window.fetch;
    renderHook(() => useBugReportCapture(false));
    expect(console.log).toBe(origLog);
    expect(window.fetch).toBe(origFetch);
  });

  it("restores originals and clears buffers when disabled after being enabled", () => {
    const origLog = console.log;
    const { result, rerender } = renderHook(({ on }) => useBugReportCapture(on), {
      initialProps: { on: true },
    });
    console.log("before disable");
    rerender({ on: false });
    expect(console.log).toBe(origLog);
    expect(JSON.parse(result.current.getCapturedData().consoleLogs)).toEqual([]);
  });

  it("never takes a screenshot on its own", () => {
    const { unmount } = renderHook(() => useBugReportCapture());
    expect(html2canvas).not.toHaveBeenCalled();
    unmount();
  });

  it("captures a JPEG that skips the bug-report dialog chrome", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    let shot: string | null = null;
    await act(async () => {
      shot = await result.current.captureScreenshot();
    });
    expect(shot).toBe("data:image/jpeg;base64,xyz");
    expect(result.current.getCapturedData().screenshot).toBe("data:image/jpeg;base64,xyz");
    const opts = vi.mocked(html2canvas).mock.calls[0][1]!;
    expect(opts.ignoreElements).toBe(isBugReportChrome);
    const clone = document.implementation.createHTMLDocument();
    opts.onclone?.(clone, clone.body);
    const css = [...clone.head.querySelectorAll("style")].map((el) => el.textContent).join("");
    expect(css).toContain("animation: none !important");
    expect(css).toContain("margin-right: 0 !important");
    unmount();
  });

  it("captures only the visible viewport", async () => {
    Object.assign(window, { scrollX: 0, scrollY: 640 });
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await act(async () => {
      await result.current.captureScreenshot();
    });
    expect(vi.mocked(html2canvas).mock.calls[0][1]).toMatchObject({
      x: 0,
      y: 640,
      width: window.innerWidth,
      height: window.innerHeight,
    });
    Object.assign(window, { scrollY: 0 });
    unmount();
  });

  it("returns null without capturing while disabled", async () => {
    const { result } = renderHook(() => useBugReportCapture(false));
    await expect(result.current.captureScreenshot()).resolves.toBeNull();
    expect(html2canvas).not.toHaveBeenCalled();
  });

  it("dedupes overlapping calls into a single in-flight capture", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await act(async () => {
      await Promise.all([result.current.captureScreenshot(), result.current.captureScreenshot()]);
    });
    expect(html2canvas).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("reuses the cached screenshot instead of capturing again", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await act(async () => {
      await result.current.captureScreenshot();
    });
    let second: string | null = null;
    await act(async () => {
      second = await result.current.captureScreenshot();
    });
    expect(second).toBe("data:image/jpeg;base64,xyz");
    expect(html2canvas).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("does not resurrect a screenshot cleared while the capture was in flight", async () => {
    let finish!: (canvas: { toDataURL: () => string }) => void;
    vi.mocked(html2canvas).mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve as typeof finish)) as never,
    );
    const { result, unmount } = renderHook(() => useBugReportCapture());
    let pending!: Promise<string | null>;
    act(() => {
      pending = result.current.captureScreenshot();
    });
    await vi.waitFor(() => expect(html2canvas).toHaveBeenCalled());
    act(() => result.current.clearScreenshot());
    finish({ toDataURL: () => "data:image/jpeg;base64,late" });
    await expect(pending).resolves.toBeNull();
    expect(result.current.getCapturedData().screenshot).toBeNull();
    unmount();
  });

  it("swallows capture failures instead of throwing", async () => {
    vi.mocked(html2canvas).mockRejectedValueOnce(new Error("tainted canvas"));
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await expect(result.current.captureScreenshot()).resolves.toBeNull();
    expect(result.current.getCapturedData().consoleLogs).toContain("screenshot capture failed");
    unmount();
  });

  it("clearScreenshot drops the cached shot", async () => {
    const { result, unmount } = renderHook(() => useBugReportCapture());
    await act(async () => {
      await result.current.captureScreenshot();
    });
    act(() => result.current.clearScreenshot());
    expect(result.current.getCapturedData().screenshot).toBeNull();
    unmount();
  });
});

describe("isBugReportChrome", () => {
  it("is true for the bug-report dialog's own overlay and content", () => {
    const el = document.createElement("div");
    el.setAttribute("data-bug-report-chrome", "");
    expect(isBugReportChrome(el)).toBe(true);
  });

  it("keeps any other modal in the shot", () => {
    for (const slot of ["dialog-overlay", "dialog-content", "alert-dialog-content"]) {
      const el = document.createElement("div");
      el.setAttribute("data-slot", slot);
      expect(isBugReportChrome(el)).toBe(false);
    }
  });
});

describe("freezeAnimations", () => {
  it("turns off animations in the cloned document", () => {
    const doc = document.implementation.createHTMLDocument();
    freezeAnimations(doc);
    expect(doc.head.querySelector("style")?.textContent).toContain("animation: none !important");
  });
});

describe("dropScrollLockGutter", () => {
  it("removes the scroll-lock margin from the cloned body", () => {
    const doc = document.implementation.createHTMLDocument();
    dropScrollLockGutter(doc);
    expect(doc.head.querySelector("style")?.textContent).toContain(
      "body[data-scroll-locked] { margin-right: 0 !important",
    );
  });
});

function fakeCanvas(lengthAt: (quality: number) => number) {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1000, height: 800 });
  const toDataURL = vi
    .spyOn(canvas, "toDataURL")
    .mockImplementation((_type?: string, quality?: number) => "x".repeat(lengthAt(quality ?? 1)));
  return { canvas, toDataURL };
}

describe("encodeScreenshot", () => {
  it("keeps the first quality that fits", () => {
    const { canvas, toDataURL } = fakeCanvas(() => 10);
    expect(encodeScreenshot(canvas, 100)).toHaveLength(10);
    expect(toDataURL).toHaveBeenCalledOnce();
  });

  it("lowers the JPEG quality until it fits", () => {
    const { canvas, toDataURL } = fakeCanvas((quality) => (quality > 0.4 ? 200 : 50));
    expect(encodeScreenshot(canvas, 100)).toHaveLength(50);
    expect(toDataURL.mock.calls.map(([, quality]) => quality)).toEqual([0.7, 0.5, 0.35]);
  });

  it("downscales when no quality fits, and returns the smallest try if nothing does", () => {
    const { canvas } = fakeCanvas((quality) => Math.round(quality * 1000));
    const drawImage = vi.fn();
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({ drawImage } as never);
    const toDataURL = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockImplementation(function (this: HTMLCanvasElement) {
        return "y".repeat(this.width);
      });
    try {
      expect(encodeScreenshot(canvas, 100)).toHaveLength(343);
      expect(drawImage).toHaveBeenCalledTimes(3);
    } finally {
      getContext.mockRestore();
      toDataURL.mockRestore();
    }
  });
});
