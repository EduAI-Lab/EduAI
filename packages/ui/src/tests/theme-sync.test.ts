import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { THEME_COOKIE_NAME, THEME_STORAGE_KEY } from "../lib/theme-bootstrap";
import { broadcastThemeChange, closeThemeSync, initThemeSync } from "../lib/theme-sync";

function setCookie(value: string) {
  document.cookie = `${THEME_COOKIE_NAME}=${value}; path=/`;
}

function clearCookies() {
  for (const row of document.cookie.split("; ")) {
    const name = row.split("=")[0];
    if (name) document.cookie = `${name}=; path=/; max-age=0`;
  }
}

const html = () => document.documentElement;

describe("theme-sync", () => {
  beforeEach(() => {
    localStorage.clear();
    clearCookies();
    html().className = "";
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({ matches: false, media: query })),
    );
  });

  afterEach(() => {
    closeThemeSync();
    vi.unstubAllGlobals();
  });

  it("adopts the shared cookie on init", () => {
    setCookie("dark");
    const onChange = vi.fn();

    initThemeSync(onChange);

    expect(onChange).toHaveBeenCalledWith("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("picks up a change another app made while this tab was in the background (#2356)", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const onChange = vi.fn();
    initThemeSync(onChange);
    onChange.mockClear();

    setCookie("dark");
    window.dispatchEvent(new Event("focus"));

    expect(onChange).toHaveBeenCalledWith("dark");
    expect(html().classList.contains("dark")).toBe(true);
  });

  it("re-checks when the tab becomes visible again", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const onChange = vi.fn();
    initThemeSync(onChange);
    onChange.mockClear();

    setCookie("dark");
    document.dispatchEvent(new Event("visibilitychange"));

    expect(onChange).toHaveBeenCalledWith("dark");
  });

  it("does nothing on focus when the cookie matches this app's theme", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    setCookie("dark");
    const onChange = vi.fn();
    initThemeSync(onChange);
    onChange.mockClear();

    window.dispatchEvent(new Event("focus"));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("stops listening after closeThemeSync", () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const onChange = vi.fn();
    initThemeSync(onChange);
    closeThemeSync();
    onChange.mockClear();

    setCookie("dark");
    window.dispatchEvent(new Event("focus"));

    expect(onChange).not.toHaveBeenCalled();
  });

  it("removes a stale .light when it applies dark", () => {
    html().classList.add("light");
    setCookie("dark");

    initThemeSync();

    expect(html().classList.contains("dark")).toBe(true);
    expect(html().classList.contains("light")).toBe(false);
    expect(html().style.colorScheme).toBe("dark");
  });

  it("writes the shared cookie and storage under the new names", () => {
    broadcastThemeChange("dark");

    expect(document.cookie).toContain(`${THEME_COOKIE_NAME}=dark`);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });
});
