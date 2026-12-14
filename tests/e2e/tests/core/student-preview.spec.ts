import { expect, test } from "@playwright/test";
import { CORE_URL } from "../../playwright.config";
import { createAdmin } from "../helpers/auth";

test("admin instructors can start, switch, expire, and exit Student Preview", async ({
  page,
  context,
}) => {
  await createAdmin(context.request, { prefix: "preview-admin" });
  const me = await context.request.get(`${CORE_URL}/api/me`);
  expect(me.ok()).toBeTruthy();
  const { id: instructorId } = await me.json();

  async function course(name: string, suffix: string) {
    const result = await context.request.post(`${CORE_URL}/api/courses`, {
      form: {
        name,
        code: `PV${Date.now()}${suffix}`,
        section: "001",
        term: "W1",
        year: "2026",
        startDate: "2026-09-08",
        department: "COSC",
        instructorUserIds: instructorId,
      },
    });
    expect(result.ok()).toBeTruthy();
    return (await result.json()).id as string;
  }

  const first = await course("Preview first course", "A");
  const second = await course("Preview second course", "B");
  expect(
    (await context.request.patch(`${CORE_URL}/api/courses/${first}/publish`)).ok(),
  ).toBeTruthy();
  await page.goto(`${CORE_URL}/courses/${first}`);
  const newTab = context.waitForEvent("page");
  await page.getByRole("button", { name: "View as student" }).click();
  const preview = await newTab;
  await expect(preview).toHaveURL(`/student-preview/${first}`);
  await expect(
    preview.getByRole("heading", { name: "Previewing as a student", exact: true }),
  ).toBeVisible();
  await preview.getByRole("link", { name: "Preview Course Chat" }).click();
  await expect(preview).toHaveURL(`/student-preview/${first}?tool=chat`);
  const question = preview.getByRole("textbox", { name: "Ask about this course" });
  await expect(question).toBeVisible();
  const endpoint = `${CORE_URL}/student-preview/${first}`;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await preview.route(endpoint, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    await held;
    await route
      .fulfill({ json: { content: "This stopped reply should not appear" } })
      .catch(() => {});
  });
  try {
    await question.fill("Explain a for loop");
    const sent = preview.waitForRequest(
      (request) => request.method() === "POST" && request.url() === endpoint,
    );
    await preview.getByRole("button", { name: "Send" }).click();
    await sent;
    await preview.getByRole("button", { name: "Stop" }).click();
    await expect(question).toBeEnabled();
    await expect(question).toHaveValue("Explain a for loop");
  } finally {
    finish();
    await preview.unroute(endpoint);
  }
  await expect(preview.getByText("This stopped reply should not appear")).toHaveCount(0);
  await preview.getByRole("link", { name: "Back to course preview" }).click();

  await preview.getByRole("link", { name: "Courses", exact: true }).click();
  await preview.getByRole("link", { name: /Preview second course/ }).click();
  await expect(preview).toHaveURL(`/student-preview/${second}`);
  await expect(page).toHaveURL(`/courses/${first}`);

  await context.clearCookies({ name: /(?:^|\.)eduai_student_preview_session$/ });
  await preview.reload();
  await expect(preview.getByRole("heading", { name: "Student preview has ended" })).toBeVisible();
  await expect(preview).toHaveURL(`/student-preview/${second}`);
  await preview.getByRole("button", { name: "Restart preview" }).click();
  await expect(
    preview.getByRole("heading", { name: "Previewing as a student", exact: true }),
  ).toBeVisible();
  await preview.getByRole("button", { name: "Exit preview" }).click();
  await expect(preview).toHaveURL(`/courses/${second}`);
});
