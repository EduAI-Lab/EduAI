/**
 * Theme storage names and the pre-paint bootstrap script shared by Core, AI
 * Tutor and Question Maker (#2356).
 *
 * Light is the default theme. Until #2356 the default was "system", and
 * `ThemeSyncInitializer` saved whatever theme an app mounted with, so nearly
 * every browser holds a "system" it never chose. The keys below are new names
 * so that saved "system" is left behind: on first read the bootstrap carries an
 * explicit light/dark over from the legacy keys and treats anything else as the
 * light default. Choosing "system" afterwards is saved under the new names and
 * kept.
 *
 * Must not read `import.meta.env`: Core inlines the script into its SSR
 * document and QM's Vite config imports this file directly.
 */

export type Theme = "light" | "dark" | "system";

/** next-themes' localStorage key in every app. */
export const THEME_STORAGE_KEY = "eduai-theme-v2";
/** Cross-app cookie, written at the shared parent domain by `theme-sync`. */
export const THEME_COOKIE_NAME = "eduai-theme-v2";
/** The theme an app uses when nothing has been chosen. */
export const DEFAULT_THEME: Theme = "light";

/** Pre-#2356 names. Read only to carry an explicit light/dark choice over. */
export const LEGACY_THEME_STORAGE_KEY = "theme";
export const LEGACY_THEME_COOKIE_NAME = "eduai-theme";

/**
 * Inline `<head>` script that applies the theme before first paint, so a page
 * never flashes the other theme while it hydrates.
 *
 * Precedence: the cross-app cookie (another app may have changed the theme
 * since this one last ran), then this app's own localStorage, then an explicit
 * light/dark under the legacy names, then light. The result is written back to
 * localStorage, where next-themes reads its initial state, so the provider
 * agrees with what was painted. The cookie is left to `theme-sync`, which knows
 * the shared cookie domain.
 *
 * ES5 on purpose: it runs before any bundle loads.
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var v=["light","dark","system"];function ck(n){var p=document.cookie.split("; ");for(var i=0;i<p.length;i++){if(p[i].indexOf(n+"=")===0){try{return decodeURIComponent(p[i].slice(n.length+1))}catch(e){return null}}}return null}function ls(k){try{return localStorage.getItem(k)}catch(e){return null}}function ok(t){return v.indexOf(t)>-1}function ld(t){return t==="light"||t==="dark"}var t=ck(${JSON.stringify(THEME_COOKIE_NAME)});if(!ok(t))t=ls(${JSON.stringify(THEME_STORAGE_KEY)});if(!ok(t)){t=ck(${JSON.stringify(LEGACY_THEME_COOKIE_NAME)});if(!ld(t))t=ls(${JSON.stringify(LEGACY_THEME_STORAGE_KEY)});if(!ld(t))t=${JSON.stringify(DEFAULT_THEME)}}try{localStorage.setItem(${JSON.stringify(THEME_STORAGE_KEY)},t)}catch(e){}var d=t==="dark"||(t==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var r=document.documentElement;r.classList.remove(d?"light":"dark");r.classList.add(d?"dark":"light");r.style.colorScheme=d?"dark":"light"}catch(e){}})()`;
