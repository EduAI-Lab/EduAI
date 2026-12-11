/**
 * Question Maker all-role end-user workflows (#1429, #1530).
 *
 * The suite drives the real QM browser UI. AI is mocked at the QM proxy
 * boundary so the generation workflow remains deterministic and does not
 * spend a live provider request during CI.
 */
import { test, expect, type APIRequestContext } from "@playwright/test";
import { CORE_URL, QM_BACKEND_URL, QM_FRONTEND_URL } from "../../playwright.config";
import {
  createAdmin,
  createInstructor,
  promoteUser,
  registerUser,
  signInThroughPage,
} from "../helpers/auth";
import { createQmCourseForInstructor } from "../helpers/qm-courses";

async function createUnitAdmin(
  request: APIRequestContext,
): Promise<{ email: string; password: string; name: string }> {
  const user = await registerUser(request, {
    prefix: "qm-unit-admin",
    name: "E2E Unit Admin",
  });
  await promoteUser(request, user.email, "UNIT_ADMIN");
  return user;
}

async function getMyId(request: APIRequestContext): Promise<string> {
  const response = await request.get(`${CORE_URL}/api/me`);
  expect(response.status()).toBe(200);
  return (await response.json()).id;
}

test.describe("Question Maker role access", () => {
  test("STUDENT sees a clear access boundary instead of the authoring app", async ({
    page,
    request,
  }) => {
    const student = await registerUser(request, { prefix: "qm-ui-student" });
    await signInThroughPage(page, student, `${QM_FRONTEND_URL}/dashboard`);

    await expect(page.getByText("Access restricted", { exact: true })).toBeVisible();
    await expect(
      page.getByText(
        "Question Maker is available to instructors, administrators, and assigned teaching",
        { exact: false },
      ),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Question Library" })).toHaveCount(0);
    // The way out sits in the rail's Account tray.
    await page
      .getByRole("navigation", { name: "Global" })
      .getByRole("button", { name: "Account", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "Account" }).getByRole("link", { name: "Back to EduAI" }),
    ).toBeVisible();
  });

  test("TA can author assigned courses but cannot open another instructor course", async ({
    page,
    playwright,
  }) => {
    const adminContext = await playwright.request.newContext();
    const instructorContext = await playwright.request.newContext();
    const taContext = await playwright.request.newContext();

    try {
      await createAdmin(adminContext, { prefix: "qm-ta-course-admin" });
      await createInstructor(instructorContext, {
        prefix: "qm-ta-course-instructor",
      });
      const ta = await registerUser(taContext, { prefix: "qm-ui-ta" });

      const taId = await getMyId(taContext);
      const { coreCourseId, qmCourseId } = await createQmCourseForInstructor(
        playwright,
        instructorContext,
        {
          name: "QM TA Assigned Course",
          code: "QM-TA-ASSIGNED",
        },
      );
      const { qmCourseId: otherQmCourseId } = await createQmCourseForInstructor(
        playwright,
        instructorContext,
        {
          name: "QM TA Unassigned Course",
          code: "QM-TA-UNASSIGNED",
        },
      );

      const enrollment = await adminContext.post(
        `${CORE_URL}/api/courses/${coreCourseId}/enrollments`,
        {
          data: { userId: taId, role: "TA" },
        },
      );
      expect(enrollment.status()).toBe(201);

      await signInThroughPage(page, ta, `${QM_FRONTEND_URL}/dashboard`);

      await expect(page.getByText("Access restricted", { exact: true })).toHaveCount(0);
      await expect(page.getByText("QM TA Assigned Course", { exact: true })).toBeVisible();
      await expect(page.getByText("QM TA Unassigned Course", { exact: true })).toHaveCount(0);

      await page.goto(`${QM_FRONTEND_URL}/courses/${qmCourseId}`);
      await expect(page.getByText("QM TA Assigned Course", { exact: true })).toBeVisible();

      await page.goto(`${QM_FRONTEND_URL}/courses/${otherQmCourseId}`);
      // A course outside the TA's list gets the same 404 as AI Tutor and Core.
      await expect(page.getByText("404 — Page not found")).toBeVisible();
    } finally {
      await adminContext.dispose();
      await instructorContext.dispose();
      await taContext.dispose();
    }
  });
});

test.describe("Question Maker authoring and AI workflows", () => {
  test("INSTRUCTOR sees a UBC outage only when the current fleet snapshot reports one", async ({
    page,
    playwright,
  }) => {
    const ctx = await playwright.request.newContext();
    try {
      const instructor = await createInstructor(ctx, { prefix: "qm-ai-status" });
      const { qmCourseId } = await createQmCourseForInstructor(playwright, ctx, {
        name: "QM AI status workflow",
        code: "QM-AI-STATUS",
      });
      let fleetState: "outage" | "operational" = "outage";
      await page.route("**/api/eduai/ai-status", (route) =>
        route.fulfill({
          json: {
            ubc: { state: fleetState },
            cloud: { state: "unknown" },
            cloudEnabled: false,
            checkedAt: new Date().toISOString(),
            stale: false,
          },
        }),
      );
      await page.route("**/api/eduai/test-api-key", (route) =>
        route.fulfill({ status: 429, json: { success: false, error: "Rate limited" } }),
      );

      await signInThroughPage(
        page,
        instructor,
        `${QM_FRONTEND_URL}/courses/${qmCourseId}/questions/new`,
      );
      const aiChoice = page.getByRole("button", { name: /Generate with AI/ });
      await expect(aiChoice).toContainText("UBC-hosted AI is temporarily unavailable.");

      fleetState = "operational";
      const failedProbe = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/eduai/test-api-key") && response.status() === 429,
      );
      await page.reload();
      await failedProbe;
      await expect(page.getByRole("button", { name: /UBC-hosted AI: operational/i })).toBeVisible();
      await expect(aiChoice).toBeEnabled();
      await expect(aiChoice).not.toContainText(/offline|temporarily unavailable|VPN/i);
      await aiChoice.click();
      await page.getByRole("button", { name: "Continue" }).click();
      const statusChip = page.getByRole("button", { name: "UBC-hosted AI status", exact: true });
      await expect(statusChip.locator("span[aria-hidden]")).toHaveClass(/bg-emerald-500/);
      await statusChip.hover();
      await expect(page.getByRole("tooltip")).toContainText("UBC-hosted AI · Online");
      await expect(page.getByText(/connection check was unsuccessful|needs UBC wifi/i)).toHaveCount(
        0,
      );
    } finally {
      await ctx.dispose();
    }
  });

  test("INSTRUCTOR can open the AI composer and review a generated question before saving", async ({
    page,
    playwright,
  }) => {
    const instructorContext = await playwright.request.newContext();

    try {
      const instructor = await createInstructor(instructorContext, {
        prefix: "qm-ui-instructor",
      });
      const { qmCourseId } = await createQmCourseForInstructor(playwright, instructorContext, {
        name: "QM Instructor AI Workflow",
        code: "QM-INSTR-AI",
      });

      await page.route("**/api/eduai/generate-questions", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            data: {
              questions: [
                {
                  content: "Which data structure uses FIFO ordering?",
                  description: "FIFO data structure",
                  difficulty: "easy",
                  reasoning_level: "factual",
                  bloom_level: "remember",
                  type: "MCQ",
                  answer: "A",
                  choices: [
                    { letter: "A", text: "Queue" },
                    { letter: "B", text: "Stack" },
                    { letter: "C", text: "Heap" },
                    { letter: "D", text: "Tree" },
                  ],
                  primary_topic_id: 1,
                },
              ],
              count: 1,
              course: {
                id: qmCourseId,
                name: "QM Instructor AI Workflow",
                code: "QM-INSTR-AI",
              },
            },
          }),
        });
      });

      await signInThroughPage(
        page,
        instructor,
        `${QM_FRONTEND_URL}/courses/${qmCourseId}/questions/new`,
      );
      // Wizard: step 1 picks the AI path, step 2 keeps the default details.
      // Choosing a start method opens Details immediately.
      await page.getByRole("button", { name: /Generate with AI/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      const prompt = page.getByRole("textbox", { name: "What should the questions cover?" });
      await expect(prompt).toBeVisible();
      await prompt.fill("FIFO data structures");
      await page.getByRole("button", { name: "Generate", exact: true }).click();

      await expect(page.getByText("Which data structure uses FIFO ordering?")).toBeVisible({
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.locator("#composer-variant-text")).toHaveValue(
        "Which data structure uses FIFO ordering?",
      );
      await expect(page.getByRole("textbox", { name: "Option A" })).toHaveValue("Queue");
      await expect(page.getByRole("radio", { name: "Reviewed" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    } finally {
      await instructorContext.dispose();
    }
  });

  test("INSTRUCTOR generates several questions at once and every kept draft is saved (#1973)", async ({
    page,
    playwright,
  }) => {
    const instructorContext = await playwright.request.newContext();

    try {
      const instructor = await createInstructor(instructorContext, {
        prefix: "qm-ui-batch",
      });
      const { qmCourseId } = await createQmCourseForInstructor(playwright, instructorContext, {
        name: "QM Instructor Batch Workflow",
        code: "QM-INSTR-BATCH",
      });
      // Saving needs a primary topic that belongs to the course.
      const topicRes = await instructorContext.post(
        `${QM_BACKEND_URL}/api/course/${qmCourseId}/topics`,
        { data: { name: "Data structures" } },
      );
      expect(topicRes.status()).toBe(201);
      const topicBody = await topicRes.json();
      const topicId = (topicBody.data ?? topicBody).id;

      const stems = [
        "Which data structure uses FIFO ordering?",
        "Which data structure uses LIFO ordering?",
        "Which structure gives O(1) average lookup by key?",
      ];
      let requestedCount: number | undefined;
      await page.route("**/api/eduai/generate-questions", async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        requestedCount = route.request().postDataJSON().numQuestions;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            success: true,
            data: {
              questions: stems.map((content, i) => ({
                content,
                description: `Batch question ${i + 1}`,
                difficulty: "medium",
                reasoning_level: "factual",
                bloom_level: "remember",
                type: "MCQ",
                answer: "A",
                choices: [
                  { letter: "A", text: `Right ${i + 1}` },
                  { letter: "B", text: `Wrong ${i + 1}` },
                ],
                primary_topic_id: topicId,
              })),
              count: stems.length,
              course: {
                id: qmCourseId,
                name: "QM Instructor Batch Workflow",
                code: "QM-INSTR-BATCH",
              },
            },
          }),
        });
      });

      await signInThroughPage(
        page,
        instructor,
        `${QM_FRONTEND_URL}/courses/${qmCourseId}/questions/new`,
      );
      // Choosing a start method opens Details immediately.
      await page.getByRole("button", { name: /Generate with AI/ }).click();
      await page.getByRole("button", { name: "Continue" }).click();
      await page
        .getByRole("textbox", { name: "What should the questions cover?" })
        .fill("Basic data structures");
      await page.getByRole("button", { name: "More questions" }).click();
      await page.getByRole("button", { name: "More questions" }).click();
      await page.getByRole("button", { name: "Generate", exact: true }).click();

      for (const stem of stems) {
        await expect(page.getByText(stem)).toBeVisible({ timeout: 15_000 });
      }
      expect(requestedCount).toBe(3);

      // Keep drafts 1 and 3, drop draft 2; only kept drafts are saved.
      await page.getByRole("checkbox", { name: "Keep draft 2" }).click();
      await page.getByRole("button", { name: "Save and Exit", exact: true }).click();

      await expect(page).toHaveURL(new RegExp(`/courses/${qmCourseId}\\?tab=questions`));

      const listRes = await instructorContext.get(
        `${QM_BACKEND_URL}/api/questions?courseId=${qmCourseId}&limit=50`,
      );
      expect(listRes.status()).toBe(200);
      const { data } = await listRes.json();
      const savedStems = (data.items as Array<{ variants: Array<{ questionText: string }> }>)
        .flatMap((q) => q.variants.map((v) => v.questionText))
        .sort();
      expect(savedStems).toEqual([stems[0], stems[2]].sort());
    } finally {
      await instructorContext.dispose();
    }
  });

  test("UNIT_ADMIN can enter the QM app but cannot triage platform bug reports", async ({
    page,
    request,
  }) => {
    const unitAdmin = await createUnitAdmin(request);
    await signInThroughPage(page, unitAdmin, `${QM_FRONTEND_URL}/dashboard`);
    // Courses opens a tray (a button); the other entries are links.
    const rail = page.getByRole("navigation", { name: "Global" });
    await expect(rail.getByRole("button", { name: "Courses", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Question Library" })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Bug reports" })).toHaveCount(0);
  });

  test("ADMIN sees the full authoring navigation including bug-report triage", async ({
    page,
    request,
  }) => {
    const admin = await createAdmin(request, { prefix: "qm-ui-admin" });
    await signInThroughPage(page, admin, `${QM_FRONTEND_URL}/dashboard`);
    const rail = page.getByRole("navigation", { name: "Global" });
    await expect(rail.getByRole("button", { name: "Courses", exact: true })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Question Library" })).toBeVisible();
    await expect(rail.getByRole("link", { name: "Bug reports" })).toBeVisible();
    // Admins land on the Question Maker overview, not the authoring dashboard.
    await expect(page.getByRole("heading", { name: "Question Maker overview" })).toBeVisible();
    await expect(page.getByText("Needs your attention")).toBeVisible();
  });
});
