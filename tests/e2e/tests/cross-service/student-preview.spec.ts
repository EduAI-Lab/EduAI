/** A real Core learner session reaches Tutor, but never Question Maker authoring. */
import { expect, test } from "@playwright/test";
import { AI_TUTOR_API_URL, AI_TUTOR_URL, CORE_URL, QM_BACKEND_URL } from "../../playwright.config";
import { importAtCourseForInstructor } from "../helpers/at-courses";
import { createInstructor, promoteUser, signIn, signOut } from "../helpers/auth";
import {
  atCourseTopicIds,
  seedLesson,
  seedMcqActivity,
  seedModule,
} from "../helpers/at-admin-fixtures";

test("a teaching enrollment can switch to a learner, answer in Tutor, and reuse a clean course", async ({
  page,
  context,
  playwright,
}) => {
  const { request } = context;
  const teacher = await createInstructor(request, { prefix: "preview-tutor" });
  const { coreCourseId, atCourseId } = await importAtCourseForInstructor(playwright, request, {
    name: "Cross-app preview course",
  });
  expect(
    (await request.patch(`${AI_TUTOR_API_URL}/api/courses/${atCourseId}/publish`)).status(),
  ).toBe(200);
  expect(
    (
      await request.post(`${CORE_URL}/api/courses/${coreCourseId}/topics`, {
        data: { name: "Recursion" },
      })
    ).status(),
  ).toBe(201);
  expect(
    (
      await request.post(`${AI_TUTOR_API_URL}/api/courses/${atCourseId}/topics/sync`, { data: {} })
    ).status(),
  ).toBe(200);
  const [topic] = await atCourseTopicIds(request, atCourseId);
  const visible = await seedModule(request, atCourseId, {
    title: "Visible preview module",
    publish: true,
  });
  const lesson = await seedLesson(request, visible.id, { publish: true });
  await seedMcqActivity(request, lesson.id, topic);
  await seedModule(request, atCourseId, { title: "Draft preview module" });

  // Equal platform roles before and after switching: verify identity, not just a role label.
  await promoteUser(request, teacher.email, "STUDENT");
  expect((await signOut(request)).ok()).toBeTruthy();
  expect((await signIn(request, teacher)).ok()).toBeTruthy();
  const me = `${CORE_URL}/api/me`;
  const owner = await (await request.get(me)).json();
  expect(owner.role).toBe("STUDENT");
  await page.goto(`${CORE_URL}/courses/${coreCourseId}`);
  await page.getByRole("link", { name: "Preview as student" }).click();
  await page.getByRole("button", { name: "Start student view" }).click();
  await page.getByRole("link", { name: "Open AI Tutor", exact: true }).click();
  await expect(page).toHaveURL(
    `${AI_TUTOR_URL}/student/courses/${atCourseId}?coreCourseId=${coreCourseId}`,
  );
  const notice = page.getByRole("complementary", { name: "Student preview mode" });
  await expect(notice).toContainText("Cross-app preview course");
  await expect(page.getByText("Visible preview module").first()).toBeVisible();
  await expect(page.getByText("Draft preview module")).toHaveCount(0);
  const learner = await (await request.get(me)).json();
  expect(learner.id).not.toBe(owner.id);
  const qmMe = await request.get(`${QM_BACKEND_URL}/api/auth/me`);
  expect(qmMe.status()).toBe(200);
  expect((await qmMe.json()).user.id).toBe(learner.id);
  expect(
    (await request.post(`${QM_BACKEND_URL}/api/course`, { data: { coreCourseId } })).status(),
  ).toBe(403);

  const player = `${AI_TUTOR_URL}/student/lesson/${lesson.id}`;
  await page.goto(player);
  const answer = page.getByRole("radio", { name: "Option A" });
  // Lesson initialization can reset an early selection. Retry only the choice, never submission.
  await expect(async () => {
    await answer.click({ timeout: 2_000 });
    await expect(answer).toBeChecked({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole("button", { name: /submit answer/i }).click();
  await expect(page.getByText("Correct!", { exact: true })).toBeVisible();
  await notice.getByRole("link", { name: "Exit preview" }).click();
  await expect(page).toHaveURL(`${CORE_URL}/student-preview/${coreCourseId}`);
  await page.getByRole("button", { name: "Exit preview" }).click();
  await expect(page.getByRole("link", { name: "Preview as student" })).toBeVisible();
  expect((await (await request.get(me)).json()).id).toBe(owner.id);

  // Starting again requires the receipt from the real Tutor service. The permanent ID is reused, not its work.
  await page.getByRole("link", { name: "Preview as student" }).click();
  await page.getByRole("button", { name: "Start student view" }).click();
  await expect(notice).toBeVisible();
  expect((await (await request.get(me)).json()).id).toBe(learner.id);
  await page.goto(player);
  await expect(answer).toBeEnabled();
  await expect(answer).not.toBeChecked();
  expect((await signOut(request)).ok()).toBeTruthy();
  expect((await request.get(`${AI_TUTOR_API_URL}/api/me`)).status()).toBe(401);
  expect((await request.get(`${QM_BACKEND_URL}/api/auth/me`)).status()).toBe(401);
});
