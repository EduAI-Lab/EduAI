/**
 * Browser-driving helpers for the AI Tutor SPA (port 3001).
 *
 * The rest of `tests/helpers/` talks to the APIs directly. These helpers exist
 * for the workflow specs that must click through the real UI the way a user
 * does (see `docs/core/developer/reference/end-to-end-user-workflows/README.md`, methodology step 2).
 *
 * Session model: AI Tutor has no login page of its own — it reads a Core
 * session cookie and its Express server revalidates it against Core on every
 * request. `page.request` shares the browser context's cookie jar, so signing
 * in through it (via the shared `helpers/auth` functions) authenticates the
 * page too, without re-implementing Core's sign-in form per spec.
 */
import { expect, type Locator, type Page } from "@playwright/test";
import { AI_TUTOR_URL } from "../../playwright.config";
import { createAdmin, promoteUser, registerUser, signIn, signOut } from "./auth";

export { AI_TUTOR_URL };

/** Sign in as a fresh ADMIN and land on AI Tutor's dashboard. */
export async function loginAsAdmin(
  page: Page,
  prefix = "at-ui-admin",
): Promise<{ email: string; password: string; name: string }> {
  const admin = await createAdmin(page.request, { prefix, name: "E2E AT Admin" });
  await gotoAiTutor(page, "/dashboard");
  return admin;
}

/**
 * Sign in as a fresh STUDENT and land on AI Tutor's dashboard.
 *
 * STUDENT is the default role of a self-registration, so no promotion or
 * re-authentication is needed — the sign-up session already carries it.
 */
export async function loginAsStudent(
  page: Page,
  prefix = "at-ui-student",
): Promise<{ email: string; password: string; name: string }> {
  const student = await registerUser(page.request, { prefix, name: "E2E AT Student" });
  await gotoAiTutor(page, "/dashboard");
  return student;
}

/**
 * Sign in as a fresh user with a platform role (no navigation).
 *
 * TA is deliberately absent: Core dropped `UserRole.TA` (a course TA is a
 * STUDENT-platform user with an `EnrollmentRole.TA` enrollment), so
 * `/api/e2e/promote` rejects it with 400.
 */
export async function signInAs(
  page: Page,
  role: "STUDENT" | "INSTRUCTOR" | "UNIT_ADMIN" | "ADMIN",
  prefix: string,
): Promise<{ email: string; password: string; name: string }> {
  const user = await registerUser(page.request, { prefix, name: `E2E ${role}` });
  if (role !== "STUDENT") {
    await promoteUser(page.request, user.email, role);
    await signOut(page.request);
    await signIn(page.request, { email: user.email, password: user.password });
  }
  return user;
}

/**
 * The global nav rail (`@eduai/ui`'s `GlobalNavRail`): the permanent top
 * platform tiles, then the Account and Courses tray buttons, Help and
 * Report a bug, and the plain nav links. The mobile drawer reuses the
 * "Global" name, but it is only mounted while open, so at the suite's
 * desktop viewport the first match is always the rail.
 */
export function sidebar(page: Page) {
  return page.getByRole("navigation", { name: "Global" }).first();
}

export type RailTray = "Account" | "Courses" | "Administration";

/**
 * Open one of the rail's flyout trays and return it. Account holds Settings,
 * Back to EduAI, the theme switch and Log out; Courses lists the
 * user's courses plus "All courses". Help isn't one of these any more
 * (#2351 review) — it's a direct link to `/help`, not a tray.
 */
export async function openRailTray(page: Page, tray: RailTray): Promise<Locator> {
  await sidebar(page).getByRole("button", { name: tray, exact: true }).click();
  const panel = page.getByRole("dialog", { name: tray });
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * The rail's permanent top platform tiles (#2351 round 4): EduAI plus every
 * sibling app this role can see, always visible and clickable — nothing to
 * open any more. Each tile is a link named for its app (`app.name`); the
 * current platform's tile is also a link, marked `aria-current="page"`
 * instead of losing its href the way the old "Switch app" dropdown's
 * current row did. Replaces this helper's old `openAppSwitcher`.
 */
export function platformTiles(page: Page): Locator {
  return sidebar(page);
}

/**
 * A section link in the shell's course menu (Content, Submissions, Feedback,
 * Analytics on a staff course page) — they replaced the page's tab bar.
 */
export function courseMenuLink(page: Page, name: string) {
  return page.getByRole("navigation", { name: "Course" }).getByRole("link", { name, exact: true });
}

/**
 * Open the bug-report dialog from the rail's own standalone tile. It used
 * to live inside the Help tray, nested; #2351's review split it out so it
 * no longer duplicates Help's one real link.
 */
export async function openBugReport(page: Page): Promise<void> {
  await sidebar(page).getByRole("button", { name: "Report a bug", exact: true }).first().click();
}

/** After a submit: wait for the "Report sent" confirmation (only shown on success), then close it. */
export async function confirmBugReportSent(page: Page): Promise<void> {
  const sent = page.getByRole("dialog", { name: "Report sent" });
  await expect(sent).toBeVisible({ timeout: 20_000 });
  await sent.getByRole("button", { name: "Done" }).click();
  await expect(sent).toBeHidden();
}

/**
 * Navigate to an AI Tutor path and wait for the SPA to finish its auth
 * bootstrap. Every authenticated route runs `requireClientUser()` in a
 * clientLoader, so "the shell is painted" is the first moment a test can
 * safely assert on page content.
 */
export async function gotoAiTutor(page: Page, path: string): Promise<void> {
  await page.goto(`${AI_TUTOR_URL}${path}`);
  await expect(sidebar(page).getByRole("link", { name: "Dashboard", exact: true })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Open the header (?) help modal and return its "Take the tour" entry — the
 * one place every app launches its guided tour from (#1754). A locator, so
 * `toHaveCount(0)` asserts that no tour is offered here.
 */
export async function openHelpTourEntry(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "Help for this page" }).click();
  const dialog = page.getByTestId("page-help-dialog");
  await expect(dialog).toBeVisible();
  return dialog.getByRole("button", { name: "Take the tour" });
}

/**
 * A rail *nav* link addressed by its `href` rather than its label. Returns a
 * locator, so `toHaveCount(0)` is a valid assertion that the entry is absent.
 *
 * Scoped to the rail's entry list rather than the whole rail, so links inside
 * an open tray, or one of the top platform tiles, never match. Courses is a
 * tray button, not a link; reach its destinations through `openRailTray`.
 */
export function sidebarLink(page: Page, href: string) {
  return sidebar(page).locator(`ul a[href="${href}"]`);
}

/** The shell's content area, for reading what a page actually rendered. */
export function shellMain(page: Page) {
  return page.getByRole("main");
}

/**
 * Every `href` in the rail, in render order: the top platform tiles and the
 * plain nav links, Help included (tray entries like Account/Courses are
 * buttons and carry none).
 *
 * For "this destination has no navigation affordance at all" assertions, where
 * asking for one link by name would pass simply because the name changed.
 */
export async function sidebarHrefs(page: Page): Promise<string[]> {
  const links = sidebar(page).getByRole("link");
  await expect(links.first()).toBeVisible();
  return links.evaluateAll((nodes) =>
    nodes.map((n) => n.getAttribute("href") ?? "").filter(Boolean),
  );
}

/** The rail's Account entry, which opens the Account tray (`openRailTray(page, "Account")`). */
export function userMenuButton(page: Page) {
  return sidebar(page).getByRole("button", { name: "Account", exact: true });
}

/**
 * The command palette (Ctrl/⌘-K), as a cmdk root rather than a dialog.
 *
 * The shell mounts the bug-report dialog alongside it, so `getByRole("dialog")`
 * is ambiguous the moment either is open. `[cmdk-root]` is unique to the
 * palette and still scopes `getByRole("combobox")` (its input) and
 * `getByRole("option")` (its items).
 */
export function commandPalette(page: Page) {
  return page.locator("[cmdk-root]").first();
}

/**
 * The card-level link for a course in a course list.
 *
 * Matched by href so it works for both the staff `CourseGridCard` title link and
 * the student `CourseCard` overlay `<a>`; `.first()` is the title, ahead of the
 * card's section links.
 */
export function courseLink(page: Page, courseId: number) {
  return page.locator(`a[href$="/courses/${courseId}"]`).first();
}

/**
 * A module/lesson row's title link on a staff course or module page
 * (`ContentListRow`), named "Module 01: <title>" / "Lesson 1.2: <title>".
 * Anchored on `: <title>$` so "X" never matches "X (renamed)".
 */
export function contentRowLink(scope: Page | Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return scope.getByRole("link", { name: new RegExp(`: ${escaped}$`) });
}

/** The whole `ContentListRow` for `title`, for its badge, drag handle and ⋯ menu. */
export function contentRow(scope: Page | Locator, title: string): Locator {
  // `has` is resolved inside each listitem, so it must be built from the page.
  const page = "goto" in scope ? scope : scope.page();
  return scope.getByRole("listitem").filter({ has: contentRowLink(page, title) });
}

/** A row's ⋯ trigger, named per item ("More options for <title>"). */
export function contentRowMenu(scope: Page | Locator, title: string): Locator {
  return contentRow(scope, title).getByRole("button", { name: `More options for ${title}` });
}

/**
 * The in-shell error state a route boundary renders (`RouteErrorState`).
 *
 * On this branch a 403/404/400 from a loader resolves to `NotFoundState`, which
 * renders *inside* `_app.tsx` — the sidebar and header stay mounted. Match its
 * heading rather than the surrounding chrome, and note that the generic copy is
 * the point: a record the caller may not see must look identical to one that
 * does not exist.
 */
export function errorBoundary(page: Page) {
  return page.getByText("404 — Page not found");
}

/** The rail's nav link labels, in render order (tray entries are buttons, not links). */
export async function sidebarLinkNames(page: Page): Promise<string[]> {
  const links = sidebar(page).getByRole("link");
  await expect(links.first()).toBeVisible();
  const names = await links.allInnerTexts();
  return names.map((n) => n.trim()).filter(Boolean);
}

/** Click a rail nav link by its visible label. */
export async function clickSidebar(page: Page, label: string): Promise<void> {
  await sidebar(page).getByRole("link", { name: label, exact: true }).first().click();
}

/**
 * Open a ⋯ menu and wait for one of its items. Right after a reload the trigger
 * is painted before it is interactive, and `_app.tsx` remounts the route once
 * `/api/me` resolves, so a bare click is swallowed or the menu it opened is torn
 * down. Retry the click until the item shows rather than clicking once.
 */
export async function openMenuItem(trigger: Locator, item: Locator): Promise<void> {
  await expect(async () => {
    await trigger.click();
    await expect(item).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}

/**
 * Open a section by its visible label and wait for it to take effect. A course
 * page's sections live in the shell's course menu, and the admin console's in
 * its Administration menu (links that set `?tab=`); other pages (settings)
 * keep a `PageTabs` tablist. Right after a reload
 * either can be painted before it is interactive, so a bare click is retried.
 */
export async function openTab(page: Page, label: string | RegExp): Promise<void> {
  // Wait for the shell first. `_app.tsx` renders a bare `<Outlet />` while
  // `useLocalUser()` is still resolving `/api/me`, then swaps in the shell
  // once the user lands — a different tree position, so the route remounts.
  // The rail only exists in the post-swap tree, so this is the point after
  // which no auth-driven remount can undo the click.
  await expect(sidebar(page).getByRole("link", { name: "Dashboard", exact: true })).toBeVisible({
    timeout: 30_000,
  });

  const courseMenu = page.getByRole("navigation", { name: /^(Course|Administration)$/ });
  if (await courseMenu.count()) {
    const link = courseMenu.getByRole("link", { name: label });
    await expect(async () => {
      if ((await link.getAttribute("aria-current")) !== "page") await link.click();
      await expect(link).toHaveAttribute("aria-current", "page", { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    return;
  }

  const tab = page.getByRole("tab", { name: label });
  await expect(tab).toBeVisible({ timeout: 30_000 });

  // Retry rather than click once: a click that lands before the tablist is
  // hydrated is swallowed silently, which then shows up as a confusing
  // assertion failure against whatever the default tab renders.
  await expect(async () => {
    if ((await tab.getAttribute("aria-selected")) !== "true") {
      await tab.click();
    }
    await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
}
