/**
 * Cross-app theme synchronization.
 *
 * The EduAI apps (Core, AI Tutor, Question Maker) run on different origins
 * (separate subdomains in prod, separate ports in dev), so neither
 * `localStorage` nor `BroadcastChannel` is shared between them — both are
 * origin-scoped. The durable cross-app channel is a COOKIE written at the shared
 * parent domain (the same domain the auth session uses via `COOKIE_DOMAIN` /
 * BetterAuth `crossSubDomainCookies`).
 *
 * Strategy:
 *  - Cookie (`THEME_COOKIE_NAME`, scoped to `VITE_COOKIE_DOMAIN`) = cross-subdomain
 *    source of truth. Each app reads it before first paint (`THEME_BOOTSTRAP_SCRIPT`),
 *    on mount, and again whenever its tab regains focus, so a change made in
 *    another app shows up without a reload (#2356).
 *  - BroadcastChannel + `storage` events = instant same-origin propagation
 *    across tabs/windows of the same app.
 *  - `localStorage` (`THEME_STORAGE_KEY`, written by next-themes) = same-origin no-flash.
 *
 * NOTE: For cross-subdomain sync to work in a deployment, set `VITE_COOKIE_DOMAIN`
 * for each app to the shared parent domain (e.g. `.eduai.ok.ubc.ca`), mirroring
 * the server `COOKIE_DOMAIN`. Without it the cookie is host-only and sync falls
 * back to same-origin behaviour.
 */

import { hasDocument, hasLocation, isBrowser } from "./runtime-env";
import { THEME_COOKIE_NAME, THEME_STORAGE_KEY, type Theme } from "./theme-bootstrap";

export type { Theme };

const BROADCAST_CHANNEL_NAME = "eduai_theme_sync";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 year

let broadcastChannel: BroadcastChannel | null = null;
/** Listeners added by `initThemeSync`, removed again by `closeThemeSync`. */
let teardown: Array<() => void> = [];

function getCookieDomain(): string | undefined {
  // import.meta.env is available in the Vite-built apps that consume @eduai/ui.
  const domain = (import.meta as { env?: Record<string, string | undefined> }).env
    ?.VITE_COOKIE_DOMAIN;
  return domain?.trim() || undefined;
}

function isTheme(value: string | null | undefined): value is Theme {
  return value === "light" || value === "dark" || value === "system";
}

function readThemeCookie(): Theme | null {
  if (!hasDocument()) return null;
  const match = document.cookie.split("; ").find((row) => row.startsWith(`${THEME_COOKIE_NAME}=`));
  if (!match) return null;
  try {
    const value = decodeURIComponent(match.slice(THEME_COOKIE_NAME.length + 1));
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

function readStoredTheme(): Theme | null {
  try {
    const value = localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

function writeThemeCookie(theme: Theme): void {
  if (!hasDocument()) return;
  const domain = getCookieDomain();
  const parts = [
    `${THEME_COOKIE_NAME}=${encodeURIComponent(theme)}`,
    "path=/",
    `max-age=${COOKIE_MAX_AGE}`,
    "SameSite=Lax",
  ];
  if (domain) parts.push(`domain=${domain}`);
  if (hasLocation() && location.protocol === "https:") {
    parts.push("Secure");
  }
  document.cookie = parts.join("; ");
}

function listen(target: EventTarget, type: string, handler: EventListener): void {
  target.addEventListener(type, handler);
  teardown.push(() => target.removeEventListener(type, handler));
}

/**
 * Initialize theme synchronization. Call once per app (after the theme provider
 * mounts). The callback receives a theme that originated from another app/tab so
 * the caller can apply it (e.g. next-themes `setTheme`).
 */
export function initThemeSync(onThemeChange?: (theme: Theme) => void): void {
  if (!isBrowser()) return;
  closeThemeSync();

  const adopt = (theme: Theme) => {
    applyTheme(theme);
    onThemeChange?.(theme);
  };

  // Cross-subdomain: adopt the shared cookie on mount (set by another app).
  const cookieTheme = readThemeCookie();
  if (cookieTheme) adopt(cookieTheme);

  // Another app may have changed the cookie while this tab sat in the
  // background; there is no cross-origin event for that, so re-read it when
  // the tab comes back. Only a value that differs from this app's own is
  // adopted, so a refocus without a change does nothing.
  const recheckCookie = () => {
    if (document.visibilityState === "hidden") return;
    const theme = readThemeCookie();
    if (theme && theme !== readStoredTheme()) adopt(theme);
  };
  listen(window, "focus", recheckCookie);
  listen(document, "visibilitychange", recheckCookie);

  try {
    broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    broadcastChannel.onmessage = (event) => {
      if (event.data?.type === "theme-changed" && isTheme(event.data.theme)) {
        adopt(event.data.theme);
      }
    };
  } catch {
    // BroadcastChannel unsupported — fall back to storage events (same-origin).
    const onStorage = ({ key, newValue }: StorageEvent) => {
      if (key === THEME_STORAGE_KEY && isTheme(newValue)) adopt(newValue);
    };
    window.addEventListener("storage", onStorage);
    teardown.push(() => window.removeEventListener("storage", onStorage));
  }
}

/**
 * Persist + propagate a theme change. Writes the shared cookie (cross-subdomain)
 * and broadcasts to same-origin tabs.
 */
export function broadcastThemeChange(theme: Theme): void {
  if (!isBrowser()) return;

  writeThemeCookie(theme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // localStorage unavailable — cookie + broadcast still cover sync.
  }
  try {
    broadcastChannel?.postMessage({ type: "theme-changed", theme });
  } catch {
    // Broadcast unavailable — storage event / cookie still cover sync.
  }
}

/**
 * Apply a theme to the document root. Mirrors next-themes' class strategy,
 * which sets `.light` as well as `.dark`; leaving a stale `.light` beside a new
 * `.dark` would let the light rules in base.css win.
 */
function applyTheme(theme: Theme): void {
  if (!isBrowser()) return;

  const html = document.documentElement;
  const isDark =
    theme === "dark" ||
    (theme === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  html.classList.toggle("dark", isDark);
  html.classList.toggle("light", !isDark);
  html.style.colorScheme = isDark ? "dark" : "light";
}

/** Close the broadcast channel and remove the listeners (call on unmount). */
export function closeThemeSync(): void {
  if (broadcastChannel) {
    broadcastChannel.close();
    broadcastChannel = null;
  }
  for (const remove of teardown) remove();
  teardown = [];
}
