/**
 * Course Chat as its own app (#1996): it lives in Core's `/chat` routes but is
 * listed in the app switcher beside the other apps. For admins it is the
 * current app on its pages, with its own rail; students, TAs and instructors
 * keep Core's rail there, which carries Course Chat itself (#2105).
 */
import { test, expect, type Page } from "@playwright/test";
import { CORE_URL } from "../../playwright.config";
import { createAdmin, createInstructor, signInThroughPage } from "../helpers/auth";

function rail(page: Page) {
  return page.getByRole("navigation", { name: "Global" }).first();
}

async function openSwitcher(page: Page) {
  // Core renders on the server; wait for hydration before clicking.
  await page.waitForLoadState("networkidle");
  await rail(page)
    .getByRole("button", { name: /^Switch app/ })
    .click();
  const tray = page.getByRole("dialog", { name: "Switch app" });
  await expect(tray).toBeVisible();
  return tray;
}

// Learner-side tests sign in as a fresh instructor: a fresh student is first
// sent to the student-ID onboarding page and then shown chat's privacy notice,
// neither of which this spec is about. The rail is the same for both roles.
test.describe("Course Chat as its own app", () => {
  test("an admin switches from Core into Course Chat and back", async ({ page, request }) => {
    const user = await createAdmin(request, { prefix: "chat-app-switch" });
    await signInThroughPage(page, user, `${CORE_URL}/dashboard`);

    // An admin's Core rail doesn't carry Course Chat; the switcher does.
    await expect(rail(page).getByRole("link", { name: "Course Chat" })).toHaveCount(0);
    const tray = await openSwitcher(page);
    // AI Tutor and Question Maker are listed only when Core is built with
    // their URLs, which the e2e image is not; Core and Course Chat always are.
    await expect(tray.getByText("EduAI", { exact: true })).toBeVisible();
    await expect(tray.getByRole("link", { name: /Course Chat/ })).toBeVisible();

    await tray.getByRole("link", { name: /Course Chat/ }).click();
    await page.waitForURL((url) => url.pathname === "/chat");
    await expect(
      rail(page).getByRole("button", { name: "Switch app, current app: Course Chat" }),
    ).toBeVisible();
    await expect(rail(page).getByRole("link", { name: "New chat" })).toBeVisible();
    for (const name of ["Courses", "Help"]) {
      await expect(rail(page).getByRole("button", { name, exact: true })).toBeVisible();
    }
    // #2208: history is in the chat page, not the rail.
    await expect(rail(page).getByRole("button", { name: "History", exact: true })).toHaveCount(0);
    await expect(rail(page).getByRole("link", { name: "Dashboard" })).toHaveCount(0);
    await expect(rail(page).getByRole("link", { name: "Course Assistant" })).toHaveCount(0);

    // And back to Core through the same switcher.
    const back = await openSwitcher(page);
    await back.getByRole("link", { name: /^EduAI/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/chat"));
    await expect(
      rail(page).getByRole("button", { name: "Switch app, current app: EduAI" }),
    ).toBeVisible();
  });

  test("an instructor's Core rail carries Course Chat and keeps it on chat pages", async ({
    page,
    request,
  }) => {
    const user = await createInstructor(request, { prefix: "chat-app-rail" });
    await signInThroughPage(page, user, `${CORE_URL}/dashboard`);
    await page.waitForLoadState("networkidle");

    await rail(page).getByRole("link", { name: "Course Chat" }).click();
    await page.waitForURL((url) => url.pathname === "/chat");
    await expect(
      rail(page).getByRole("button", { name: "Switch app, current app: EduAI" }),
    ).toBeVisible();
    await expect(rail(page).getByRole("link", { name: "Course Chat" })).toBeVisible();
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

  test("on a phone the header switcher lists Course Chat too", async ({ page, request }) => {
    const user = await createAdmin(request, { prefix: "chat-app-mobile" });
    await page.setViewportSize({ width: 375, height: 760 });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: "Switch app, current app: Course Chat" }).click();
    const sheet = page.getByRole("dialog", { name: "Switch app" });
    await expect(sheet.getByText("Course Chat", { exact: true })).toBeVisible();
    await expect(sheet.getByRole("link", { name: /^EduAI/ })).toBeVisible();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(375);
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

  test("on a phone an instructor's header switcher links to Course Chat", async ({
    page,
    request,
  }) => {
    const user = await createInstructor(request, { prefix: "chat-app-mobile-instr" });
    await page.setViewportSize({ width: 375, height: 760 });
    await signInThroughPage(page, user, `${CORE_URL}/chat`);
    await page.waitForLoadState("networkidle");

    await page.getByRole("button", { name: "Switch app, current app: EduAI" }).click();
    const sheet = page.getByRole("dialog", { name: "Switch app" });
    await expect(sheet.getByText("EduAI", { exact: true })).toBeVisible();
    await expect(sheet.getByRole("link", { name: /Course Chat/ })).toBeVisible();
  });
});
