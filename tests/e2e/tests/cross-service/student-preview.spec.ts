import { expect, test } from "@playwright/test";
import { AI_TUTOR_API_URL, AI_TUTOR_URL, CORE_URL } from "../../playwright.config";
import { importAtCourseForInstructor } from "../helpers/at-courses";
import { createInstructor, promoteUser, signIn, signOut } from "../helpers/auth";
import { seedModule } from "../helpers/at-admin-fixtures";

test("a course instructor with a Student platform role can preview published AI Tutor content until exit", async ({
  page,
  context,
  playwright,
}) => {
  const teacher = await createInstructor(context.request, { prefix: "preview-tutor" });
  const { coreCourseId, atCourseId } = await importAtCourseForInstructor(
    playwright,
    context.request,
    {
      name: "Cross-app preview course",
    },
  );
  const publish = await context.request.patch(
    `${AI_TUTOR_API_URL}/api/courses/${atCourseId}/publish`,
  );
  expect(publish.ok()).toBeTruthy();
  const visible = await seedModule(context.request, atCourseId, {
    title: "Visible preview module",
  });
  const modulePublish = await context.request.patch(
    `${AI_TUTOR_API_URL}/api/modules/${visible.id}/publish`,
  );
  expect(modulePublish.ok()).toBeTruthy();
  await seedModule(context.request, atCourseId, { title: "Draft preview module" });

  // Keep the active teaching enrollment while switching the fixture's platform role.
  await promoteUser(context.request, teacher.email, "STUDENT");
  expect((await signOut(context.request)).ok()).toBeTruthy();
  expect((await signIn(context.request, teacher)).ok()).toBeTruthy();
  const me = await context.request.get(`${CORE_URL}/api/me`);
  expect(me.ok()).toBeTruthy();
  expect(await me.json()).toMatchObject({ role: "STUDENT" });

  const tutorPath = `/student-preview/${coreCourseId}`;
  const tutorApi = `${AI_TUTOR_API_URL}/api${tutorPath}`;
  expect((await context.request.get(tutorApi)).status()).toBe(410);

  await page.goto(`${CORE_URL}/courses/${coreCourseId}`);
  const popup = context.waitForEvent("page");
  await page.getByRole("button", { name: "View as student" }).click();
  const corePreview = await popup;
  await expect(corePreview.getByRole("heading", { name: "Previewing as a student" })).toBeVisible();

  const tutorLink = corePreview.getByRole("link", { name: "Preview AI Tutor" });
  await expect(tutorLink).toHaveAttribute("href", `${AI_TUTOR_URL}${tutorPath}`);
  await tutorLink.click();
  const tutor = corePreview;
  await expect(tutor).toHaveURL(`${AI_TUTOR_URL}${tutorPath}`);
  await expect(tutor.getByText("Previewing as a student")).toBeVisible();
  await expect(tutor.getByRole("button", { name: "Module: Visible preview module" })).toBeVisible();
  await expect(tutor.getByText("Draft preview module")).toHaveCount(0);
  const exitCore = await context.newPage();
  await exitCore.goto(`${CORE_URL}/student-preview/${coreCourseId}`);
  await exitCore.getByRole("button", { name: "Exit preview" }).click();
  expect((await context.request.get(tutorApi)).status()).toBe(410);
  await tutor.reload();
  await expect(tutor.getByRole("heading", { name: "Student preview has ended" })).toBeVisible();
});
