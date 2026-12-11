import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LEGACY_THEME_COOKIE_NAME,
  LEGACY_THEME_STORAGE_KEY,
  THEME_BOOTSTRAP_SCRIPT,
  THEME_COOKIE_NAME,
  THEME_STORAGE_KEY,
} from "../lib/theme-bootstrap";

/** Runs the exact string the apps inline into <head>. */
function runBootstrap() {
  new Function(THEME_BOOTSTRAP_SCRIPT)();
}

function setCookie(name: string, value: string) {
  document.cookie = `${name}=${encodeURIComponent(value)}; path=/`;
}

function clearCookies() {
  for (const row of document.cookie.split("; ")) {
    const name = row.split("=")[0];
    if (name) document.cookie = `${name}=; path=/; max-age=0`;
  }
}

function stubPrefersDark(dark: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({ matches: dark && query.includes("dark"), media: query })),
  );
}

const html = () => document.documentElement;

describe("THEME_BOOTSTRAP_SCRIPT (#2356)", () => {
  beforeEach(() => {
    localStorage.clear();
    clearCookies();
    html().className = "";
    html().style.colorScheme = "";
    stubPrefersDark(true);
  });

  afterEach(() => vi.unstubAllGlobals());

  it("defaults to light, even when the OS prefers dark", () => {
    runBootstrap();

    expect(html().classList.contains("light")).toBe(true);
    expect(html().classList.contains("dark")).toBe(false);
    expect(html().style.colorScheme).toBe("light");
    // Written back so next-themes starts from the painted theme.
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("drops a legacy 'system', which the old sync code saved unasked", () => {
    localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "system");
    setCookie(LEGACY_THEME_COOKIE_NAME, "system");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(html().classList.contains("light")).toBe(true);
  });

  it("carries an explicit legacy dark over", () => {
    localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "dark");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(html().classList.contains("dark")).toBe(true);
    expect(html().style.colorScheme).toBe("dark");
  });

  it("prefers the legacy cross-app cookie over this app's legacy storage", () => {
    localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "dark");
    setCookie(LEGACY_THEME_COOKIE_NAME, "light");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("ignores legacy names once the new storage holds a choice", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    localStorage.setItem(LEGACY_THEME_STORAGE_KEY, "dark");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("keeps a 'system' chosen after the switch and follows the OS", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "system");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("system");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("lets the cross-app cookie win over this app's storage, before first paint", () => {
    // Another app switched to dark after this one last saved light.
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    setCookie(THEME_COOKIE_NAME, "dark");

    runBootstrap();

    expect(html().classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("ignores an unrecognised cookie value", () => {
    setCookie(THEME_COOKIE_NAME, "purple");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");

    runBootstrap();

    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });

  it("swaps a server-rendered class rather than adding a second one", () => {
    html().classList.add("light");
    localStorage.setItem(THEME_STORAGE_KEY, "dark");

    runBootstrap();

    expect(html().classList.contains("dark")).toBe(true);
    expect(html().classList.contains("light")).toBe(false);
  });

  it("still paints when localStorage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });

    runBootstrap();

    expect(html().classList.contains("light")).toBe(true);
    vi.restoreAllMocks();
  });
});
