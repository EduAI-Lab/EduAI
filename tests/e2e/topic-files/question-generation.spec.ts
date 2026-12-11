/**
 * Browser -> QM -> Core -> PostgreSQL -> deterministic AI provider -> draft UI.
 * No application API is intercepted; only the external AI provider is a fixture.
 */
import { test, expect, type APIRequestContext, type Page } from "@playwright/test";
import { QM_BACKEND_URL as QM, QM_FRONTEND_URL as UI } from "../playwright.config";
import { createInstructor, signInThroughPage } from "../tests/helpers/auth";
import { createQmCourseForInstructor } from "../tests/helpers/qm-courses";

const FIXTURE = process.env.QM_TOPIC_FIXTURE_URL;
if (!FIXTURE) throw new Error("Set QM_TOPIC_FIXTURE_URL to the test-only fixture/provider server.");

test.beforeEach(({ page }) => {
  page.on("pageerror", (error) => console.error("QM browser error:", error.stack));
  page.on("console", (message) => {
    if (message.type() === "error") console.error("QM console:", message.text());
  });
  page.on("requestfailed", (request) =>
    console.error("QM failed request:", request.url(), request.failure()?.errorText),
  );
});

// Only API clients need explicit Fetch Metadata; browsers generate their own.
function apiFixture(playwright: any) {
  return {
    request: {
      newContext: () =>
        playwright.request.newContext({ extraHTTPHeaders: { "Sec-Fetch-Site": "same-origin" } }),
    },
  };
}

async function setup(playwright: any) {
  const api: APIRequestContext = await apiFixture(playwright).request.newContext();
  const user = await createInstructor(api, { prefix: "qm-topic-files" });
  const course = await createQmCourseForInstructor(apiFixture(playwright), api, {
    name: "QM topic E2E course",
  });
  const response = await api.post(FIXTURE + "/fixture", {
    data: { coreCourseId: course.coreCourseId },
  });
  expect(response.status(), await response.text()).toBe(201);
  const fixture = await response.json();
  const sync = await api.post(QM + "/api/course/" + course.qmCourseId + "/sync-topics");
  expect(sync.ok(), await sync.text()).toBeTruthy();
  const topicsResponse = await api.get(QM + "/api/course/" + course.qmCourseId + "/topics");
  expect(topicsResponse.ok()).toBeTruthy();
  const payload = await topicsResponse.json();
  await api.post(FIXTURE + "/reset");
  return { api, user, ...course, fixture, topics: payload.data ?? payload };
}

async function details(
  page: Page,
  state: Awaited<ReturnType<typeof setup>>,
  primary = "Trees",
  secondary = false,
) {
  await signInThroughPage(page, state.user, UI + "/courses/" + state.qmCourseId + "/questions/new");
  await expect(page.getByRole("button", { name: "Continue", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Generate with AI/ }).click();
  await page
    .getByRole("combobox")
    .filter({ hasText: /Trees|Sorting|Astronomy|Empty|Select primary topic/ })
    .click();
  await page.getByRole("option", { name: primary, exact: true }).click();
  if (secondary) {
    await page.getByRole("combobox", { name: "Add topic" }).click();
    await page.getByRole("option", { name: "Sorting", exact: true }).click();
    await page.keyboard.press("Escape");
  }
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  const summary = page.getByTestId("details-summary");
  await expect(summary.getByText(primary, { exact: true })).toBeVisible();
  if (secondary) await expect(summary.getByText("Sorting", { exact: true })).toBeVisible();
  await page.locator("#ai-model").click();
  await page.getByRole("option", { name: /QM topic E2E/ }).click();
  await page
    .getByLabel("What should the questions cover?")
    .fill("Ask a question grounded in the selected-topic course files.");
}

test("@qm-review-generation generates without topics and creates the first course topic", async ({
  page,
  playwright,
}) => {
  const state = await setup(playwright);
  try {
    const emptyCourse = await createQmCourseForInstructor(apiFixture(playwright), state.api, {
      name: "General generation without topics",
    });
    await signInThroughPage(
      page,
      state.user,
      UI + "/courses/" + emptyCourse.qmCourseId + "/questions/new",
    );
    await page.getByRole("button", { name: /Generate with AI/ }).click();
    await expect(page.getByText(/No topics yet/)).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.locator("#ai-model").click();
    await page.getByRole("option", { name: /QM topic E2E/ }).click();
    await page
      .getByLabel("What should the questions cover?")
      .fill("GENERAL_GENERATION_E2E: ask a basic arithmetic question.");
    const requestPromise = page.waitForRequest(
      (request) =>
        request.url().endsWith("/api/eduai/generate-questions") && request.method() === "POST",
    );
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    expect((await requestPromise).postDataJSON().topicIds).toEqual([]);
    await expect(
      page.getByText("General generation draft: what is two plus two?", { exact: true }),
    ).toBeVisible();
    const createdQuestion = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/api/questions"),
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saved = await createdQuestion;
    expect(saved.status()).toBe(201);
    expect(saved.request().postDataJSON().primaryTopicId).toBeNull();
    expect((await saved.json()).data.primaryTopicId).toBeNull();
    await expect(page.getByText("Question saved as a draft.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Edit details", exact: true }).click();
    await page.getByRole("button", { name: "Add topic", exact: true }).click();
    await page.getByLabel("New topic name").fill("Arithmetic");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("combobox").filter({ hasText: "Arithmetic" })).toBeVisible();
    await page.getByRole("button", { name: "Clear topics for general generation" }).click();
    await page.reload();
    await page.getByRole("button", { name: /Generate with AI/ }).click();
    await expect(
      page.getByRole("combobox").filter({ hasText: "Select primary topic" }),
    ).toBeVisible();
  } finally {
    await state.api.dispose();
  }
});

for (const action of ["finish", "stop"] as const) {
  test(`@qm-progressive shows the first draft before the second completion and can ${action}`, async ({
    page,
    playwright,
  }) => {
    const state = await setup(playwright);
    try {
      await details(page, state);
      await page
        .getByLabel("What should the questions cover?")
        .fill("PROGRESSIVE_E2E: ask about trees.");
      await page.getByRole("button", { name: "More questions" }).click();
      await page.getByRole("button", { name: "Generate", exact: true }).click();

      const first = page.getByText("First progressive draft", { exact: true });
      const second = page.getByText("Second progressive draft", { exact: true });
      const stop = page.getByRole("button", { name: "Stop generation" });
      await expect(first).toBeVisible();
      await expect(stop).toBeVisible();
      await expect(second).toHaveCount(0);

      if (action === "finish") {
        await expect
          .poll(async () => {
            const response = await state.api.post(FIXTURE + "/release-progressive");
            return response.status();
          })
          .toBe(200);
        await expect(second).toBeVisible();
      } else {
        await stop.click();
        await expect(second).toHaveCount(0);
      }
      await expect(stop).toHaveCount(0);
      await expect(first).toBeVisible();
      await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    } finally {
      await state.api.post(FIXTURE + "/reset");
      await state.api.dispose();
    }
  });
}

test("@qm-readable-drafts formats questions and answers and excludes discarded drafts from saving", async ({
  page,
  playwright,
}) => {
  const state = await setup(playwright);
  try {
    await details(page, state);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByText("Written response", { exact: true }).click();
    await expect(page.getByRole("radio", { name: /Written response/ })).toBeChecked();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page
      .getByLabel("What should the questions cover?")
      .fill(
        "READABILITY_E2E: generate two short-answer questions with code and clear explanations.",
      );
    await page.getByRole("button", { name: "More questions" }).click();
    const generated = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/eduai/generate-questions") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    const response = await generated;
    expect(response.ok(), await response.text()).toBeTruthy();
    const responseText = await response.text();
    const payload = response.headers()["content-type"]?.includes("ndjson")
      ? responseText
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .find((event) => event.type === "complete")
      : JSON.parse(responseText);
    const cards = page.getByRole("list", { name: "Generated drafts" }).locator(":scope > li");
    await expect(cards).toHaveCount(2);
    const first = cards.first();
    const question = first.getByRole("region", { name: "Question", exact: true });
    await expect(question.getByText("this loop", { exact: true })).toBeVisible();
    await expect(question.locator("pre")).toContainText("    print(n)");
    await expect(question.getByRole("listitem")).toHaveCount(2);
    const answer = first.getByRole("region", { name: "Model answer", exact: true });
    await expect(answer.getByRole("heading", { name: "Reasoning" })).toBeVisible();
    await expect(answer.getByRole("listitem")).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        first.evaluate((element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.left >= 0 && bounds.right <= window.innerWidth;
        }),
      )
      .toBe(true);
    await first.screenshot({ path: test.info().outputPath("readable-draft.png") });
    await expect(cards.nth(1).getByText("this extra question", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Discard draft 2" }).click();
    await expect(cards).toHaveCount(1);
    await expect(page.getByText("this extra question", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("list", { name: "Generated drafts" })).toHaveCount(0);
    const savedResponse = await state.api.get(QM + "/api/questions", {
      params: { courseId: state.qmCourseId, limit: 100, offset: 0 },
    });
    expect(savedResponse.ok(), await savedResponse.text()).toBeTruthy();
    const { data } = await savedResponse.json();
    const questions = Array.isArray(data) ? data : data.items;
    const variants = questions.flatMap((question: any) => question.variants);
    expect(variants).toHaveLength(1);
    expect(variants[0].questionText).toBe(payload.data.questions[0].content);
    expect(variants[0].answer).toBe(payload.data.questions[0].answer);
    const providerCalls = await (await state.api.get(FIXTURE + "/requests")).json();
    expect(JSON.stringify(providerCalls[0].messages)).toContain(
      "READABLE QUESTION AND ANSWER TEXT",
    );
  } finally {
    await state.api.dispose();
  }
});

test("@qm-topic-preferences restores primary and secondary topics after reopening the composer", async ({
  page,
  playwright,
}) => {
  const state = await setup(playwright);
  try {
    await details(page, state, "Trees", true);
    await page.reload();
    await page.getByRole("button", { name: /Write it myself/ }).click();
    await expect(page.getByRole("combobox").filter({ hasText: "Trees" })).toBeVisible();
    await expect(page.getByRole("combobox").filter({ hasText: "Sorting" })).toBeVisible();
    await page.getByRole("combobox").filter({ hasText: "Sorting" }).click();
    await page.getByRole("option", { name: "Sorting", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("combobox", { name: "Add topic" })).toHaveText("Add topic");
    await page.getByRole("combobox").filter({ hasText: "Trees" }).click();
    await page.getByRole("option", { name: "Astronomy", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: /Generate with AI/ }).click();
    await expect(page.getByRole("combobox").filter({ hasText: "Astronomy" })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Add topic" })).toBeVisible();
    expect(await (await state.api.get(FIXTURE + "/requests")).json()).toEqual([]);
  } finally {
    await state.api.dispose();
  }
});

for (const scenario of [
  { label: "Write it myself", activation: "click" },
  { label: "Generate with AI", activation: "click" },
  { label: "Write it myself", activation: "Enter" },
  { label: "Generate with AI", activation: "Space" },
]) {
  test(`@qm-start-buttons ${scenario.label} opens Details with ${scenario.activation}`, async ({
    page,
    playwright,
  }) => {
    const state = await setup(playwright);
    try {
      await signInThroughPage(
        page,
        state.user,
        UI + "/courses/" + state.qmCourseId + "/questions/new",
      );
      const choice = page.getByRole("button", { name: new RegExp(scenario.label) });
      await expect(page.getByRole("button", { name: "Continue", exact: true })).toHaveCount(0);
      if (scenario.activation === "click") await choice.click();
      else {
        await choice.focus();
        await choice.press(scenario.activation);
      }
      const details = page
        .getByRole("navigation", { name: "Steps" })
        .getByRole("button", { name: /Details/ });
      await expect(details).toHaveAttribute("aria-current", "step");
      await page.getByRole("radio", { name: /Hard/ }).check();
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(choice).toHaveAttribute("aria-pressed", "true");
      await expect(page.getByRole("button", { name: "Continue", exact: true })).toHaveCount(0);
      await choice.click();
      await expect(details).toHaveAttribute("aria-current", "step");
      await expect(page.getByRole("radio", { name: /Hard/ })).toBeChecked();
      await page.getByRole("button", { name: "Back", exact: true }).click();
      const other = scenario.label === "Generate with AI" ? "Write it myself" : "Generate with AI";
      await page.getByRole("button", { name: new RegExp(other) }).click();
      await expect(details).toHaveAttribute("aria-current", "step");
      await expect(page.getByRole("radio", { name: /Hard/ })).toBeChecked();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      const editorStep = other === "Generate with AI" ? "Generate & review" : "Write question";
      await expect(
        page
          .getByRole("navigation", { name: "Steps" })
          .getByRole("button", { name: new RegExp(editorStep) }),
      ).toHaveAttribute("aria-current", "step");
      expect(await (await state.api.get(FIXTURE + "/requests")).json()).toEqual([]);
    } finally {
      await state.api.dispose();
    }
  });
}

for (const secondary of [false, true]) {
  test(
    "@qm-topic-files generates a draft with " +
      (secondary ? "primary and secondary files" : "only primary files"),
    async ({ page, playwright }) => {
      const state = await setup(playwright);
      try {
        await details(page, state, "Trees", secondary);
        const pending = page.waitForResponse(
          (r) =>
            r.url().endsWith("/api/eduai/generate-questions") && r.request().method() === "POST",
        );
        await page.getByRole("button", { name: "Generate", exact: true }).click();
        const response = await pending;
        expect(response.status(), await response.text()).toBe(200);
        const names = secondary ? ["Trees", "Sorting"] : ["Trees"];
        const ids = state.topics.filter((t: any) => names.includes(t.name)).map((t: any) => t.id);
        expect(response.request().postDataJSON().topicIds.sort()).toEqual(ids.sort());
        const result = await response.json();
        expect(result.data.sources.map((s: any) => s.id).sort()).toEqual(
          names.map((n) => state.fixture.files[n].id).sort(),
        );
        const calls = await (await state.api.get(FIXTURE + "/requests")).json();
        expect(calls).toHaveLength(1);
        const content = JSON.stringify(calls[0].messages);
        expect(content).toContain("TREE_E2E_CANARY");
        expect(content).not.toContain("UNRELATED_E2E_CANARY");
        if (secondary) expect(content).toContain("SORT_E2E_CANARY");
        else expect(content).not.toContain("SORT_E2E_CANARY");
        await expect(
          page.getByText("E2E grounded question: what defines a tree?", { exact: true }),
        ).toBeVisible();
      } finally {
        await state.api.dispose();
      }
    },
  );
}

test("@qm-generation-save saves a selection without exiting, then generates more and saves on exit", async ({
  page,
  playwright,
}) => {
  const state = await setup(playwright);
  try {
    await details(page, state);
    const save = page.getByRole("button", { name: "Save", exact: true });
    const exit = page.getByRole("button", { name: "Save and Exit", exact: true });
    await expect(save).toBeDisabled();
    await expect(exit).toBeDisabled();
    const text = "E2E grounded question: what defines a tree?";
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: "Keep draft 1", exact: true }).uncheck();
    await expect(save).toBeDisabled();
    await expect(exit).toBeDisabled();
    await page.getByRole("checkbox", { name: "Keep draft 1", exact: true }).check();

    await save.click();
    await expect(page.getByRole("list", { name: "Generated drafts" })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`/courses/${state.qmCourseId}/questions/new$`));
    await expect(save).toBeDisabled();
    await expect(exit).toBeDisabled();
    const persisted = async () => {
      const response = await state.api.get(QM + "/api/questions", {
        params: { courseId: state.qmCourseId, limit: 100, offset: 0 },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
      const { data } = await response.json();
      const questions = Array.isArray(data) ? data : data.items;
      return questions.flatMap((question: any) => question.variants);
    };
    expect((await persisted()).map((variant: any) => variant.questionText)).toEqual([text]);

    await page.getByRole("button", { name: "Generate", exact: true }).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    await exit.click();
    await expect(page).toHaveURL(new RegExp(`/courses/${state.qmCourseId}\\?tab=questions$`));
    const variants = await persisted();
    expect(variants.map((variant: any) => variant.questionText)).toEqual([text, text]);
    expect(new Set(variants.map((variant: any) => variant.id)).size).toBe(2);
    await expect(page.getByText(text, { exact: true }).first()).toBeVisible();
  } finally {
    await state.api.dispose();
  }
});

test("@qm-topic-files shows a missing-file error without calling AI", async ({
  page,
  playwright,
}) => {
  const state = await setup(playwright);
  try {
    await details(page, state, "Empty");
    const pending = page.waitForResponse(
      (r) => r.url().endsWith("/api/eduai/generate-questions") && r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    const response = await pending;
    expect(response.status()).toBe(422);
    expect((await response.json()).code).toBe("SELECTED_TOPICS_HAVE_NO_USABLE_FILES");
    await expect(
      page.getByText(/A selected topic has no usable course files/).first(),
    ).toBeVisible();
    expect(await (await state.api.get(FIXTURE + "/requests")).json()).toEqual([]);
  } finally {
    await state.api.dispose();
  }
});

test("@qm-topic-files rejects another course's topic before calling AI", async ({ playwright }) => {
  const state = await setup(playwright);
  try {
    const other = await createQmCourseForInstructor(apiFixture(playwright), state.api, {
      name: "QM topic E2E foreign course",
    });
    const seed = await state.api.post(FIXTURE + "/fixture", {
      data: { coreCourseId: other.coreCourseId },
    });
    expect(seed.status()).toBe(201);
    expect(
      (await state.api.post(QM + "/api/course/" + other.qmCourseId + "/sync-topics")).ok(),
    ).toBeTruthy();
    const payload = await (
      await state.api.get(QM + "/api/course/" + other.qmCourseId + "/topics")
    ).json();
    const foreign = (payload.data ?? payload).find((t: any) => t.name === "Trees");
    expect(foreign).toBeTruthy();
    const response = await state.api.post(QM + "/api/eduai/generate-questions", {
      data: {
        courseId: state.qmCourseId,
        topicIds: [foreign.id],
        prompt: "Generate a question",
        numQuestions: 1,
        model: "vllm:qm-topic-e2e",
      },
    });
    expect(response.status()).toBe(400);
    expect((await response.json()).code).toBe("INVALID_SELECTED_TOPICS");
    expect(await (await state.api.get(FIXTURE + "/requests")).json()).toEqual([]);
  } finally {
    await state.api.dispose();
  }
});
