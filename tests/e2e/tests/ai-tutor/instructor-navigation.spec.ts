/**
 * AI Tutor INSTRUCTOR — shell and navigation workflows (browser-driven).
 *
 * An instructor uses the *instructor shell* (`usesInstructorShell()`), the same
 * one unit admins and TAs get: one `/dashboard` landing page, one `/instructor`
 * course list, and no screen of its own. What separates the role is scope —
 * courses they are enrolled on as INSTRUCTOR — and the absence of the admin
 * console. These tests walk the chrome that wraps every one of those screens.
 *
 * They assert the instructor *shape* of the shell (which nav entries, which
 * header controls, which palette groups) rather than counts or course names
 * that move between runs.
 */
import { test, expect } from "@playwright/test";
import { AI_TUTOR_API_URL, AI_TUTOR_URL, CORE_URL } from "../../playwright.config";
import { signInThroughPage } from "../helpers/auth";
import { createTeachingInstructor, type InstructorFixture } from "../helpers/at-instructor";
import {
  commandPalette,
  confirmBugReportSent,
  gotoAiTutor,
  openBugReport,
  openHelpTourEntry,
  openRailTray,
  platformTiles,
  sidebar,
} from "../helpers/at-ui";

let fx: InstructorFixture;

test.beforeAll(async ({ playwright }) => {
  const ctx = await playwright.request.newContext();
  try {
    fx = await createTeachingInstructor(playwright, ctx, { secondCourse: true });
  } finally {
    await ctx.dispose();
  }
});

test.afterAll(async () => {
  await fx?.dispose();
});

test.describe("INSTRUCTOR shell and navigation", () => {
  test("signing in via Core lands on the instructor dashboard", async ({ page }) => {
    // AI Tutor has no sign-in of its own: it reads a Core session cookie and
    // its Express server revalidates it against Core on every request.
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible({
      timeout: 30_000,
    });
    // The rail's Account tray carries the signed-in user; only an ADMIN gets a
    // role badge there.
    const account = await openRailTray(page, "Account");
    await expect(account.getByRole("button", { name: "Log out" })).toBeVisible();
    await expect(account.getByText("Admin", { exact: true })).toHaveCount(0);
  });

  test("the rail offers EduAI and the other apps as top tiles, Dashboard, Ask AI, Courses, Help and Back to EduAI", async ({
    page,
  }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // EduAI and Question Maker are the permanent top platform tiles (#2351
    // round 4); Ask AI isn't one of those (it's part of Core, not a
    // platform of its own) so it's a regular link instead, restored
    // (#2351 review) same as before #2351. Help is also a direct link now
    // (#2351 review); only Courses still opens a tray. App origins come
    // from AI Tutor's build-time URLs, which need not match this runner's,
    // so only their shape is pinned.
    const rail = sidebar(page);
    await expect(rail.getByRole("link", { name: "EduAI", exact: true })).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/?$/,
    );
    await expect(rail.getByRole("link", { name: "Question Maker", exact: true })).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/?$/,
    );
    await expect(rail.getByRole("link", { name: "AI Tutor", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(rail.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute(
      "href",
      "/dashboard",
    );
    await expect(rail.getByRole("link", { name: "Ask AI", exact: true })).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/chat$/,
    );
    await expect(rail.getByRole("link", { name: "Help", exact: true })).toHaveAttribute(
      "href",
      "/help",
    );
    await expect(rail.getByRole("button", { name: "Courses", exact: true })).toBeVisible();
    await (await openRailTray(page, "Courses")).getByRole("link", { name: "All courses" }).click();
    await page.waitForURL(`${AI_TUTOR_URL}/instructor`);

    // "Back to EduAI" sits in the Account tray. Core's origin comes from AI
    // Tutor's build-time VITE_CORE_URL, which need not match this runner's
    // CORE_URL, so only its path is pinned.
    const account = await openRailTray(page, "Account");
    await expect(account.getByRole("link", { name: "Back to EduAI" })).toHaveAttribute(
      "href",
      /^https?:\/\/[^/]+\/dashboard$/,
    );
  });

  test("the sidebar carries no admin entry", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // `canAccessAdminConsole` is ADMIN-only, so the console is not merely
    // unreachable — it is never advertised. (The route itself is covered by
    // instructor-access-boundaries.spec.ts.)
    await expect(sidebar(page).locator('a[href="/admin"]')).toHaveCount(0);
  });

  test("landing on `/` routes to the role's home", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    await page.goto(`${AI_TUTOR_URL}/`);
    // `routeForRole` sends every supported role to /dashboard; this is also
    // where the post-sign-out bounce and the sidebar logo land.
    await page.waitForURL(`${AI_TUTOR_URL}/dashboard`, { timeout: 30_000 });
    await expect(page.getByRole("heading", { name: /Welcome back/ })).toBeVisible();
  });

  test("the command palette jumps to a page", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // Opened from the header control rather than the Ctrl-K accelerator: the
    // shortcut needs the document to hold focus, which is not guaranteed
    // immediately after a cross-origin sign-in redirect, and the button is the
    // affordance a mouse-only user has anyway.
    await page.getByRole("button", { name: "Open command palette" }).click();
    const palette = commandPalette(page);
    await expect(palette).toBeVisible();

    // Three groups, one of which is the suite switcher. "Settings" is here even
    // though the sidebar nav has no Settings entry.
    await expect(page.locator("[cmdk-group-heading]", { hasText: "Go to" })).toBeVisible();
    await expect(palette.getByRole("option", { name: "Settings" })).toBeVisible();

    // Driven to its destination, not merely listed.
    await palette.getByRole("option", { name: "Settings" }).click();
    await page.waitForURL(`${AI_TUTOR_URL}/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });

  test("the command palette switches course", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);
    const second = fx.second!;

    await page.getByRole("button", { name: "Open command palette" }).click();
    const palette = commandPalette(page);
    await expect(palette).toBeVisible();
    await expect(page.locator("[cmdk-group-heading]", { hasText: "Switch course" })).toBeVisible();

    // #1208: courses are searched server-side, so typing narrows against the
    // whole taught set rather than whatever happened to be preloaded.
    await palette.getByRole("combobox").fill(second.name);
    const option = palette.getByRole("option", { name: second.name });
    await expect(option).toBeVisible({ timeout: 15_000 });
    await option.click();

    await page.waitForURL(`${AI_TUTOR_URL}/instructor/courses/${second.atCourseId}`);
    await expect(page.getByText(second.code).first()).toBeVisible();
  });

  test("the Account tray reaches Settings", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // The only Settings route a mouse-only user is likely to find: the rail
    // itself has no Settings entry.
    await (await openRailTray(page, "Account")).getByRole("link", { name: "Settings" }).click();

    await page.waitForURL(`${AI_TUTOR_URL}/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });

  test("the top tiles offer the other EduAI apps, permanently (#2351 round 4)", async ({
    page,
  }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    const rail = platformTiles(page);
    await expect(rail.getByRole("link", { name: "EduAI", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Question Maker", exact: true })).toBeVisible();
    // AI Tutor's own tile is still a link — marked aria-current rather than
    // losing its href (the old "Switch app" dropdown's current row had none).
    await expect(rail.getByRole("link", { name: "AI Tutor", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("the header reports AI service availability", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // Two chips whose accessible name carries the state — the only in-app
    // signal that the model backends are reachable. Assert the shape of the
    // name, not a particular state: which backend is up varies by environment.
    await expect(page.getByRole("button", { name: /^UBC-hosted AI: / })).toBeVisible();
    // Cloud providers are off by default (#2275), which hides the cloud chip.
    await expect(page.getByRole("button", { name: /^Managed cloud AI: / })).toHaveCount(0);
  });

  test("the header toggles light and dark theme", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    const toggle = page.getByRole("button", { name: /^Switch to (dark|light) mode$/ });
    const before = await toggle.getAttribute("aria-label");
    await toggle.click();
    // The control renames itself to the *other* direction, which is the only
    // in-header evidence the theme actually changed.
    await expect(toggle).not.toHaveAttribute("aria-label", before ?? "");
  });

  test("the header files a bug report, and refuses an incomplete one first", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    await openBugReport(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Report a bug");
    // Available to every role, with an anonymous option and diagnostics off by default.
    await expect(dialog).toContainText("Submit anonymously");
    await expect(dialog.getByRole("switch", { name: "Include diagnostics" })).not.toBeChecked();

    // An empty submit names *both* outstanding fields at once rather than
    // surfacing them one refusal at a time.
    await dialog.getByRole("button", { name: "Submit report" }).click();
    await expect(dialog.getByText("Please provide at least 10 characters")).toBeVisible();
    await expect(dialog.getByText("Please select a bug type")).toBeVisible();

    // A description alone is still not enough: the type is independently
    // required, so a report cannot arrive untriageable.
    await dialog
      .getByLabel("Description")
      .fill("Filed by the instructor E2E suite; safe to close.");
    await dialog.getByRole("button", { name: "Submit report" }).click();
    await expect(dialog.getByText("Please provide at least 10 characters")).toHaveCount(0);
    await expect(dialog.getByText("Please select a bug type")).toBeVisible();

    // Complete now: "Report sent" only shows once `onSubmit` resolved without throwing.
    await dialog.getByLabel("Bug type").click();
    await page.getByRole("option", { name: "Other" }).click();
    await dialog.getByRole("button", { name: "Submit report" }).click();
    await confirmBugReportSent(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("the Help guide is labelled for this role", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);
    await gotoAiTutor(page, "/help");

    await expect(page.getByRole("heading", { name: "Help & guide" })).toBeVisible();
    // `getRoleViewLabel("INSTRUCTOR")` — the badge names the view being read.
    await expect(page.getByText("Instructor", { exact: true }).first()).toBeVisible();
    // The staff topic is gated on the teaching roles and names instructors first.
    await expect(
      page.getByRole("link", { name: "For instructors, TAs, and unit admins" }),
    ).toBeVisible();
  });

  test("no guided tour is offered to an instructor", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    // `resolveHelpTourId` offers STUDENT/TA the learner tours and UNIT_ADMIN
    // the unit tour — INSTRUCTOR gets none, so the help modal has no tour
    // entry. `tour-access.ts` says why: the unit-admin tour is unit-scoped and
    // staff-voiced, and extending it to instructors would need its own copy
    // rather than another role in the list. Asserted on both routes the
    // unit-admin tour is offered from, so a future instructor tour turns this
    // into a deliberate, visible change.
    await expect(await openHelpTourEntry(page)).toHaveCount(0);

    await gotoAiTutor(page, "/instructor");
    await expect(await openHelpTourEntry(page)).toHaveCount(0);
  });

  test("breadcrumbs trace the content hierarchy", async ({ page }) => {
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);
    await gotoAiTutor(page, `/instructor/courses/${fx.course.atCourseId}`);

    // A course page's breadcrumb is the course crumb then its section
    // (`course › Content`); the rail's Courses tray replaced a Courses crumb.
    // The course crumb is the switcher, not a plain label — covered as its own
    // workflow in instructor-course-detail.spec.ts.
    const crumbs = page.getByRole("navigation", { name: "breadcrumb" });
    await expect(crumbs.getByRole("button", { name: fx.course.name })).toBeVisible();
    await expect(crumbs.getByText("Content", { exact: true })).toBeVisible();
  });

  test("signing out returns to Core and drops the session", async ({ page }) => {
    // Safe against the shared fixture: each test gets its own browser context,
    // so signing out here drops this context's cookie, not the account.
    await signInThroughPage(page, fx, `${AI_TUTOR_URL}/dashboard`);

    await (await openRailTray(page, "Account")).getByRole("button", { name: "Log out" }).click();

    // Logout navigates to "/", which bounces to Core's login because there is
    // no session left to route on.
    await page.waitForURL((url) => url.origin === CORE_URL, { timeout: 30_000 });
    expect(page.url()).toContain(CORE_URL);

    // The session is really gone, not just navigated away from: the API that
    // every screen reads from no longer recognises this context…
    const me = await page.request.get(`${AI_TUTOR_API_URL}/api/me`);
    expect(me.status(), "the session cookie must no longer authenticate").toBe(401);

    // …and a protected route bounces back to Core rather than rendering.
    await page.goto(`${AI_TUTOR_URL}/instructor`);
    await page.waitForURL((url) => url.origin === CORE_URL, { timeout: 30_000 });
  });
});
