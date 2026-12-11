/**
 * AI Tutor UNIT_ADMIN — shell and navigation workflows (browser-driven).
 *
 * Every test here drives the real AI Tutor SPA through Chromium: sign in via
 * Core's login form, then click through the app the way a unit admin would.
 *
 * Auth model: AI Tutor has no sign-in of its own. It validates each request by
 * forwarding the caller's cookie to Core's `POST /api/sessions/validate`, and
 * that response is what carries `role` and `authorizedUnits` into the app — so
 * a Core session is both necessary and sufficient (see access.spec.ts).
 *
 * The fixture is built once for the file: it provisions an admin, an
 * instructor and two Core courses, which is far too much setup to repeat per
 * test, and none of these tests mutate it.
 */
import { test, expect } from "@playwright/test";
import { AI_TUTOR_URL } from "../../playwright.config";
import { signInThroughPage } from "../helpers/auth";
import { createUnitAdmin, type UnitAdminFixture } from "../helpers/at-unit-admin";
import {
  commandPalette,
  openHelpTourEntry,
  openRailTray,
  platformTiles,
  sidebar,
  sidebarHrefs,
  sidebarLink,
} from "../helpers/at-ui";

let ua: UnitAdminFixture;

test.beforeAll(async ({ playwright }) => {
  const ctx = await playwright.request.newContext();
  try {
    ua = await createUnitAdmin(playwright, ctx);
  } finally {
    await ctx.dispose();
  }
});

test.afterAll(async () => {
  await ua?.dispose();
});

test.describe("UNIT_ADMIN shell and navigation", () => {
  test("signing in lands the unit admin on the role-aware dashboard", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    // heroCopy(UNIT_ADMIN) in routes/dashboard.tsx — proves the role reached
    // the client, not merely that some dashboard rendered.
    await expect(page.getByText("Your unit's courses and administration.")).toBeVisible();
    // The Account tray carries the signed-in user; only an ADMIN gets a role
    // badge there, so a unit admin must not be shown as one.
    const account = await openRailTray(page, "Account");
    await expect(account.getByRole("button", { name: "Log out" })).toBeVisible();
    await expect(account.getByText("Admin", { exact: true })).toHaveCount(0);
  });

  test("the rail exposes Dashboard, Ask AI, Courses and Help — and no Admin entry", async ({
    page,
  }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    await expect(sidebarLink(page, "/dashboard")).toBeVisible();
    // Ask AI is a regular link (#2351 review); Help is too (#2351 review) —
    // only Courses still opens a tray.
    await expect(sidebar(page).getByRole("link", { name: "Ask AI", exact: true })).toBeVisible();
    await expect(sidebarLink(page, "/help")).toBeVisible();
    await expect(sidebar(page).getByRole("button", { name: "Courses", exact: true })).toBeVisible();

    const hrefs = await sidebarHrefs(page);
    // The admin console is ADMIN-only in both places now: `getNavForUser()`
    // gates the entry on `canAccessAdminConsole()`, and `routes/admin.tsx`
    // admits only ADMIN. There is nothing here to navigate to, and typing the
    // URL gets a 404 (unit-admin-admin-console.spec.ts).
    expect(hrefs).not.toContain("/admin");
    // Student-side navigation must not appear for a staff role either.
    expect(hrefs).not.toContain("/student");
  });

  test("Courses in the sidebar opens the instructor course shell", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    await (await openRailTray(page, "Courses")).getByRole("link", { name: "All courses" }).click();
    await page.waitForURL(`${AI_TUTOR_URL}/instructor`);
    await expect(page.getByText("Browse your courses and manage their content.")).toBeVisible();
  });

  test("the command palette offers navigation and a unit-scoped course switcher", async ({
    page,
  }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);
    // Wait for hydration: the shortcut is bound by the palette component, so
    // pressing it before the SPA has mounted silently does nothing. The click
    // moves focus into the document so the keydown reaches that listener.
    await expect(page.getByText("Your unit's courses and administration.")).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 5 } });

    const palette = commandPalette(page);
    await expect(async () => {
      await page.keyboard.press("Control+k");
      await expect(palette).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 20_000 });

    for (const item of ["Dashboard", "Courses", "Settings", "Help"]) {
      await expect(palette.getByRole("option", { name: item, exact: true })).toBeVisible();
    }

    // "Switch course" is fed by the same unit-scoped /api/courses list as the
    // course pages, so the in-unit course is offered here.
    await palette.getByRole("combobox").fill(ua.course.name);
    await expect(palette.getByRole("option").first()).toContainText(ua.course.name);

    // …and selecting it actually switches course, rather than merely listing it.
    await palette.getByRole("option").first().click();
    await page.waitForURL(`${AI_TUTOR_URL}/instructor/courses/${ua.course.atCourseId}`);
    await expect(page.getByRole("heading", { name: ua.course.name, level: 1 })).toBeVisible();
  });

  test("the Account tray is a second route into Settings", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    // The palette is one way in (covered above); the rail's Account tray is the
    // other, and it is the only one a mouse-only user is likely to find.
    await (await openRailTray(page, "Account")).getByRole("link", { name: "Settings" }).click();

    await page.waitForURL(`${AI_TUTOR_URL}/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });

  test("the help modal offers the unit tour, and says when it starts elsewhere", async ({
    page,
  }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    // `resolveHelpTourId` gives UNIT_ADMIN the staff-voiced unit tour; the
    // learner-voiced student tours stay out of scope for this role. On the two
    // routes `unit-admin-orientation` visits it starts in place…
    await expect(await openHelpTourEntry(page)).toBeVisible();
    await expect(page.getByTestId("page-help-dialog")).not.toContainText("starts on another page");
    await page.keyboard.press("Escape");

    await page.goto(`${AI_TUTOR_URL}/instructor`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Browse your courses and manage their content.")).toBeVisible();
    await expect(await openHelpTourEntry(page)).toBeVisible();
    await page.keyboard.press("Escape");

    // …and elsewhere the modal says up front that it starts on another page.
    await page.goto(`${AI_TUTOR_URL}/settings`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await expect(await openHelpTourEntry(page)).toBeVisible();
    await expect(page.getByTestId("page-help-dialog")).toContainText("starts on another page");
  });

  test("the guided tour runs, and its copy is written for a unit admin", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);
    await expect(page.getByText("Your unit's courses and administration.")).toBeVisible();

    // Driven, not merely offered: the point of this row is that the tour a unit
    // admin gets is the staff one, not a learner tour retitled.
    await (await openHelpTourEntry(page)).click();

    const tour = page.getByTestId("tour-overlay");
    await expect(tour).toBeVisible({ timeout: 15_000 });
    await expect(tour).toContainText("A quick tour of your unit");

    // Step 2 lands on the unit rollup — proof the tour advances through its own
    // anchors rather than sitting on the button that started it.
    await tour.getByRole("button", { name: "Next" }).click();
    await expect(tour).toContainText("Your unit at a glance");

    await tour.getByRole("button", { name: "Close tour" }).click();
    await expect(tour).toHaveCount(0);
  });

  test("the header reports AI service availability", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    // Shell chrome every role sees: two independent chips whose accessible name
    // carries the state (`${label}: ${state}`). It is the only in-app signal
    // that the model backends are reachable, so a unit admin diagnosing "the
    // tutor is broken" starts here.
    await expect(page.getByRole("button", { name: /^UBC-hosted AI: / })).toBeVisible();
    // Cloud providers are off by default (#2275), which hides the cloud chip.
    await expect(page.getByRole("button", { name: /^Managed cloud AI: / })).toHaveCount(0);
  });

  test("the root path routes a unit admin to their dashboard", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    // `routes/home.tsx` resolves the landing route from the session role via
    // `routeForRole`. It is also where a sign-out lands, so it must not strand
    // a signed-in staff user on the loading shell.
    await page.goto(`${AI_TUTOR_URL}/`, { waitUntil: "domcontentloaded" });

    await expect(page).toHaveURL(`${AI_TUTOR_URL}/dashboard`, { timeout: 15_000 });
    await expect(page.getByText("Your unit's courses and administration.")).toBeVisible();
  });

  test("the command palette navigates to the page it is asked for", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);
    await expect(page.getByText("Your unit's courses and administration.")).toBeVisible();

    // The header button is the mouse-driven route into the same palette.
    await page.getByRole("button", { name: "Open command palette" }).click();
    await commandPalette(page).getByRole("option", { name: "Settings", exact: true }).click();
    await page.waitForURL(`${AI_TUTOR_URL}/settings`);
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });

  test("the top tiles offer the other EduAI apps and mark AI Tutor as current (#2351)", async ({
    page,
  }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    const rail = platformTiles(page);
    await expect(rail.getByRole("link", { name: "EduAI", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Question Maker", exact: true })).toBeVisible();
    // The current app's own tile is still a link, just marked aria-current.
    await expect(rail.getByRole("link", { name: "AI Tutor", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("Help renders the unit-administrator guide", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/help`);

    await expect(page.getByRole("heading", { name: "Help & guide" })).toBeVisible();
    // HelpView labels the guide with the caller's own role.
    await expect(page.getByText("Unit administrator", { exact: true })).toBeVisible();
    // STAFF section — unit admins share the instructor/TA guidance.
    await expect(
      page.locator("#teaching").getByText("For instructors, TAs, and unit admins"),
    ).toBeVisible();
  });

  test("the theme toggle switches the app between light and dark", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/dashboard`);

    const toggle = page.getByRole("button", { name: /Switch to (dark|light) mode/ });
    const before = await toggle.getAttribute("aria-label");
    await toggle.click();
    await expect(toggle).not.toHaveAttribute("aria-label", before!);
  });

  test("signing out from Settings ends the session and locks the app", async ({ page }) => {
    await signInThroughPage(page, ua, `${AI_TUTOR_URL}/settings`);

    await page.getByRole("button", { name: "Log out" }).click();

    // Sign-out proxies to Core, so the dashboard can no longer render its
    // unit-admin hero once the session is gone.
    await expect(async () => {
      await page.goto(`${AI_TUTOR_URL}/dashboard`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText("Your unit's courses and administration.")).toHaveCount(0);
    }).toPass({ timeout: 20_000 });
  });
});
