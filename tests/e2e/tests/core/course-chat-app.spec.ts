/**
 * Ask AI as its own app (#1996): it lives in Core's `/chat` routes. #2351
 * round 4 moved cross-platform switching to the rail's permanent top
 * platform tiles for every role — Ask AI was never one of those tiles (it's
 * part of Core, not a platform of its own), so it's a regular rail link
 * instead, for every role (#2351 review restored this for admin too — the
 * old "Switch app" dropdown this spec used to drive covered that case). For
 * admins Ask AI is still the current app on its own pages, with its own
 * rail; students, TAs and instructors keep Core's rail there, which carries
 * Ask AI itself (#2105).
 */
import { test, expect, type Page } from "@playwright/test";
import { CORE_URL } from "../../playwright.config";
import { createAdmin, createInstructor, signInThroughPage } from "../helpers/auth";

function rail(page: Page) {
  return page.getByRole("navigation", { name: "Global" }).first();
}

// Learner-side tests sign in as a fresh instructor: a fresh student is first
// sent to the student-ID onboarding page and then shown chat's privacy notice,
// neither of which this spec is about. The rail is the same for both roles.
test.describe("Ask AI as its own app", () => {
  test("an admin switches from Core into Ask AI and back", async ({ page, request }) => {
    const user = await createAdmin(request, { prefix: "chat-app-switch" });
    await signInThroughPage(page, user, `${CORE_URL}/dashboard`);
    await page.waitForLoadState("networkidle");

    // Ask AI is a regular rail link, same as every other role.
    await expect(rail(page).getByRole("link", { name: "Ask AI", exact: true })).toBeVisible();
    // AI Tutor and Question Maker are listed as top tiles only when Core is
    // built with their URLs, which the e2e image is not; EduAI's own tile
    // always is, and stays marked current since Ask AI counts as "on the
    // core platform" (`isOnCorePlatform`).
    const eduAiTile = rail(page).getByRole("link", { name: "EduAI", exact: true });
    await expect(eduAiTile).toHaveAttribute("aria-current", "page");

    await rail(page).getByRole("link", { name: "Ask AI", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/chat");
    await expect(eduAiTile).toHaveAttribute("aria-current", "page");
    await expect(rail(page).getByRole("link", { name: "New chat" })).toBeVisible();
    await expect(rail(page).getByRole("button", { name: "Courses", exact: true })).toBeVisible();
    await expect(rail(page).getByRole("link", { name: "Help", exact: true })).toBeVisible();
    // #2208: history is in the chat page, not the rail.
    await expect(rail(page).getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    // Admin's own rail here is Course Chat's (`useCourseChatNavModel`), which
    // carries no Dashboard — that's Core's.
    await expect(rail(page).getByRole("link", { name: "Dashboard" })).toHaveCount(0);
    await expect(rail(page).getByRole("link", { name: "Course Assistant" })).toHaveCount(0);

    // Back to Core through the same permanent tile.
    await eduAiTile.click();
    await page.waitForURL((url) => !url.pathname.startsWith("/chat"));
    await expect(eduAiTile).toHaveAttribute("aria-current", "page");
    await expect(rail(page).getByRole("link", { name: "Dashboard", exact: true })).toBeVisible();
  });

  test("an instructor's Core rail carries Ask AI and keeps it on chat pages", async ({
    page,
    request,
  }) => {
    const user = await createInstructor(request, { prefix: "chat-app-rail" });
    await signInThroughPage(page, user, `${CORE_URL}/dashboard`);
    await page.waitForLoadState("networkidle");

    await rail(page).getByRole("link", { name: "Ask AI" }).click();
    await page.waitForURL((url) => url.pathname === "/chat");
    // A non-admin keeps Core's own rail on chat pages (`withChatEntries`) —
    // same Dashboard, same Ask AI link, just patched to start a new chat in
    // place instead of a round trip through `/chat`.
    await expect(rail(page).getByRole("link", { name: "EduAI", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(rail(page).getByRole("link", { name: "Ask AI" })).toBeVisible();
    await expect(rail(page).getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    await expect(rail(page).getByRole("link", { name: "New chat" })).toHaveCount(0);

    await rail(page).getByRole("link", { name: "Dashboard" }).click();
    await page.waitForURL((url) => url.pathname === "/dashboard");
  });

  test("the chat page shows its own history with New chat (#2208)", async ({ page, request }) => {
    const user = await createInstructor(request, { prefix: "chat-app-history" });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);

    const history = page.getByRole("complementary", { name: "Chat history" });
    await expect(history).toBeVisible();
    await expect(history.getByRole("button", { name: "New chat" })).toBeVisible();
  });

  test("an instructor with no published course gets no Course Assistant", async ({
    page,
    request,
  }) => {
    const instructor = await createInstructor(request, { prefix: "chat-app-instructor" });
    await signInThroughPage(page, instructor, `${CORE_URL}/chat`);
    await expect(rail(page).getByRole("link", { name: "Course Assistant" })).toHaveCount(0);
  });

  test("on a phone the header's platform tile stays on EduAI, and the drawer still offers Ask AI", async ({
    page,
    request,
  }) => {
    const user = await createAdmin(request, { prefix: "chat-app-mobile" });
    await page.setViewportSize({ width: 375, height: 760 });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);
    await page.waitForLoadState("networkidle");

    // #2351 round 4 replaced the mobile header's "Switch app" sheet with the
    // same permanent top tiles the desktop rail has, just compacted; there's
    // nothing to open any more.
    const header = page.locator("header");
    await expect(header.getByRole("link", { name: "EduAI", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(375);

    // Ask AI itself is reachable through the drawer, like any other rail link.
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("link", { name: "New chat" })).toBeVisible();
  });

  test("on a phone the composer toolbar keeps Assistive Mode in view (#2246)", async ({
    page,
    request,
  }) => {
    const user = await createInstructor(request, { prefix: "chat-app-composer" });
    await page.setViewportSize({ width: 360, height: 760 });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);
    await page.waitForLoadState("networkidle");

    // The larger chips (#2249) once filled a sideways-scrolling row and hid this toggle.
    for (const name of ["Assistive Mode", "Focus mode", "Chat settings"]) {
      await expect(page.getByRole("button", { name, exact: true })).toBeInViewport({ ratio: 1 });
    }
  });

  test("on a phone an instructor can reach Ask AI from the drawer on chat pages too", async ({
    page,
    request,
  }) => {
    const user = await createInstructor(request, { prefix: "chat-app-mobile-instr" });
    await page.setViewportSize({ width: 375, height: 760 });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);
    await page.waitForLoadState("networkidle");

    const header = page.locator("header");
    await expect(header.getByRole("link", { name: "EduAI", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.getByRole("button", { name: "Open navigation menu" }).click();
    const drawer = page.getByRole("dialog", { name: "Navigation" });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole("link", { name: "Ask AI" })).toBeVisible();
  });
});
