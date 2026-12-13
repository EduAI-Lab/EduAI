/** Browser contract: GET only confirms; the POST switches every tab. Logout is not exit. */
import { expect, test } from "@playwright/test";
import { CORE_URL } from "../../playwright.config";
import { createAdmin } from "../helpers/auth";

for (const end of ["exit", "logout"] as const) {
  test(`confirmed student view across Core tabs: ${end}`, async ({ page, context, playwright }) => {
    const { request } = context;
    await createAdmin(request, { prefix: `preview-${end}` });
    const me = `${CORE_URL}/api/me`;
    const owner = await (await request.get(me)).json();
    expect(owner.role).toBe("ADMIN");
    const name = `Preview ${end}`;
    const created = await request.post(`${CORE_URL}/api/courses`, {
      form: {
        name,
        code: `PV${Date.now()}`,
        section: "001",
        term: "W1",
        year: "2026",
        startDate: "2026-09-08",
        department: "COSC",
        instructorUserIds: owner.id,
      },
    });
    expect(created.status()).toBe(201);
    const { id } = await created.json();
    const course = `${CORE_URL}/courses/${id}`;
    const confirm = `${CORE_URL}/student-preview/${id}`;
    await page.goto(confirm);
    await expect(
      page.getByText("Students cannot open this course until it is published."),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Start student view" })).toHaveCount(0);
    expect((await request.patch(`${CORE_URL}/api/courses/${id}/publish`)).status()).toBe(200);
    const sibling = await context.newPage();
    await sibling.goto(course);
    const entry = { name: "Preview as student", exact: true };
    await expect(sibling.getByRole("link", entry)).toBeVisible();
    await page.goto(course);
    await page.getByRole("link", entry).click();
    await expect(page).toHaveURL(confirm);
    await expect(page.getByText(/All EduAI tabs in this browser/)).toBeVisible();
    expect((await (await request.get(me)).json()).id).toBe(owner.id);

    // An independent client holding the original session distinguishes revocation from cookie removal.
    const original = await playwright.request.newContext({
      storageState: await context.storageState(),
    });
    try {
      await page.getByRole("button", { name: "Start student view" }).click();
      await expect(page).toHaveURL(course);
      const notice = { name: "Student preview mode" };
      await expect(page.getByRole("complementary", notice)).toContainText(name);
      await expect(sibling.getByRole("complementary", notice)).toBeVisible();
      const learner = await (await request.get(me)).json();
      expect(learner.role).toBe("STUDENT");
      expect(learner.id).not.toBe(owner.id);
      await expect(page.getByRole("link", { name: "Chat about this course" })).toHaveAttribute(
        "href",
        `/chat?courseId=${id}`,
      );
      if (end === "exit") {
        await page.getByRole("link", { name: "Exit preview" }).click();
        await expect(page).toHaveURL(confirm);
        expect((await (await request.get(me)).json()).id).toBe(learner.id);
        await page.getByRole("button", { name: "Exit preview" }).click();
        await expect(page).toHaveURL(course);
        await expect(sibling.getByRole("link", entry)).toBeVisible();
        expect((await (await request.get(me)).json()).id).toBe(owner.id);
      } else {
        const logout = await request.post(`${CORE_URL}/auth/logout`, { maxRedirects: 0 });
        expect(logout.headers().location).toBe("/auth/login");
        expect((await request.get(me)).status()).toBe(401);
        expect((await original.get(me)).status()).toBe(401);
        await sibling.goto(confirm);
        await expect(sibling).toHaveURL(`${CORE_URL}/auth/login`);
      }
    } finally {
      await original.dispose();
    }
  });
}
