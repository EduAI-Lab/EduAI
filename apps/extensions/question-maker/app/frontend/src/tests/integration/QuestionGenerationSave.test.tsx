// @vitest-environment jsdom
/** Real composer, router, wizard controls and question service; only HTTP and
 * external course/AI/session dependencies are substituted. No CMPS requests. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { AxiosError, type AxiosAdapter } from "axios";
import api from "@/services/api";
import type { questionService } from "@/services/questionService";
import { QuestionComposerPage } from "@/pages/QuestionComposerPage";
import { courseService } from "@/services/courseService";
import { saveQuestionTopicPreferences } from "@/lib/questionTopicPreferences";

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("@/hooks/useQmPermissions", () => ({
  useQmPermissionsForCourse: () => ({
    user: { id: "integration-author" },
    canApproveVariant: true,
    canCreateQuestion: true,
    hasCourseAccess: true,
    accessLoading: false,
  }),
}));
vi.mock("@/hooks/useEduAIStatus", () => ({
  useEduAIStatus: () => ({
    status: "ok",
    refresh: vi.fn(),
    questionGenerationPhase: null,
    setQuestionGenerationPhase: vi.fn(),
  }),
}));
vi.mock("@/services/courseService", () => ({
  courseService: {
    getCourse: vi.fn(async () => ({ id: 5, code: "TEST101", name: "Test course" })),
    getCourseTopics: vi.fn(async () => [{ id: "t1", name: "Trees" }]),
  },
}));
vi.mock("@/services/eduaiService", () => ({
  default: {
    listModels: vi.fn(async () => [{ id: "vllm:test", label: "Fixture", provider: "vllm" }]),
    listCourses: vi.fn(async () => [{ id: "5", code: "TEST101" }]),
    generateQuestions: generate,
  },
}));
vi.mock("@/services/apiKeyStorage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/apiKeyStorage")>();
  return {
    ...actual,
    apiKeyStorage: {
      ...actual.apiKeyStorage,
      buildApiKeysForModel: vi.fn(async () => ({})),
      getProviderFromModel: vi.fn(() => "vllm"),
      requiresApiKey: vi.fn(() => false),
    },
  };
});

const originalAdapter = api.defaults.adapter;
let saved: Array<Parameters<typeof questionService.createVariant>[1]>;
let failNextVariant: boolean;
let createdTopics: Array<string | null>;
let releaseWrite: (() => void) | undefined;
let blockWrite: Promise<void> | undefined;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  saveQuestionTopicPreferences("integration-author", 5, {
    primaryTopicId: "t1",
    secondaryTopicIds: [],
  });
  vi.mocked(courseService.getCourseTopics).mockResolvedValue([
    { id: "t1", name: "Trees", courseId: 5, createdAt: "", updatedAt: "" },
  ]);
  saved = [];
  createdTopics = [];
  failNextVariant = false;
  blockWrite = undefined;
  releaseWrite = undefined;
  generate.mockResolvedValue({
    data: {
      questions: ["First?", "Second?"].map((content) => ({
        type: "MCQ",
        content,
        answer: "A",
        difficulty: "medium",
        reasoning_level: "factual",
        choices: [
          { letter: "A", text: "Correct" },
          { letter: "B", text: "Incorrect" },
        ],
      })),
    },
  });
  let nextId = 100;
  const adapter: AxiosAdapter = async (config) => {
    const body = JSON.parse(config.data);
    if (blockWrite) await blockWrite;
    let data;
    if (config.method === "post" && config.url === "/api/questions") {
      createdTopics.push(body.primaryTopicId);
      data = { ...body, id: nextId++ };
    } else if (
      config.method === "post" &&
      /^\/api\/questions\/\d+\/variants$/.test(config.url ?? "")
    ) {
      if (failNextVariant) {
        failNextVariant = false;
        throw new AxiosError("Save unavailable", "ERR_NETWORK", config);
      }
      saved.push(body);
      data = { ...body, id: nextId++ };
    } else throw new Error(`Unexpected HTTP request: ${config.method} ${config.url}`);
    return {
      config,
      data: { success: true, data },
      status: 201,
      statusText: "Created",
      headers: {},
    };
  };
  api.defaults.adapter = adapter;
});
afterEach(() => {
  releaseWrite?.();
  cleanup();
  vi.unstubAllGlobals();
  api.defaults.adapter = originalAdapter;
  vi.clearAllMocks();
});

function renderComposer() {
  render(
    <MemoryRouter initialEntries={["/courses/5/questions/new"]}>
      <Routes>
        <Route path="/courses/:courseId/questions/new" element={<QuestionComposerPage />} />
        <Route path="/courses/:courseId" element={<p>Question bank destination</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function start() {
  renderComposer();
  fireEvent.click(await screen.findByRole("button", { name: /Generate with AI/ }));
  await screen.findByText("Trees");
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(screen.getByLabelText("What should the questions cover?"), {
    target: { value: "Trees" },
  });
  fireEvent.click(screen.getByRole("button", { name: "More questions" }));
  fireEvent.click(screen.getByRole("button", { name: /^Generate$/ }));
  await screen.findByText("First?");
}

describe("start-button navigation integration", () => {
  it("adds to restored topics and shows the complete selection in Details, review, and the request", async () => {
    vi.mocked(courseService.getCourseTopics).mockResolvedValue([
      { id: "t1", name: "Trees", courseId: 5, createdAt: "", updatedAt: "" },
      { id: "t2", name: "Sorting", courseId: 5, createdAt: "", updatedAt: "" },
      { id: "t3", name: "Graphs", courseId: 5, createdAt: "", updatedAt: "" },
    ]);
    saveQuestionTopicPreferences("integration-author", 5, {
      primaryTopicId: "t2",
      secondaryTopicIds: ["t3"],
    });
    renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: /Generate with AI/ }));
    await screen.findByText("Sorting");
    const picker = screen.getByRole("combobox", { name: "Add topic" });
    expect(within(picker).getByText("Graphs")).toBeVisible();
    fireEvent.click(picker);
    expect(screen.queryByRole("option", { name: "Sorting" })).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("option", { name: "Trees" }));
    expect(within(picker).getByText("Trees")).toBeVisible();
    expect(within(picker).getByText("Graphs")).toBeVisible();
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const summary = within(screen.getByTestId("details-summary"));
    for (const topic of ["Sorting", "Graphs", "Trees"]) {
      expect(summary.getByText(topic)).toBeVisible();
    }
    fireEvent.click(screen.getByRole("button", { name: "Edit details" }));
    expect(
      within(screen.getByRole("combobox", { name: "Add topic" })).getByText("Trees"),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText("What should the questions cover?"), {
      target: { value: "Selected topics" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Generate$/ }));
    await waitFor(() =>
      expect(generate.mock.calls[0]?.[0]).toMatchObject({ topicIds: ["t2", "t3", "t1"] }),
    );
  });

  it.each(["Write it myself", "Generate with AI"])(
    "%s opens Details without Continue",
    async (label) => {
      renderComposer();
      const button = await screen.findByRole("button", { name: new RegExp(label) });
      expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
      fireEvent.click(button);
      expect(screen.queryByRole("group", { name: "How to start" })).toBeNull();
      expect(await screen.findByRole("radiogroup", { name: "Difficulty" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      if (label === "Generate with AI") {
        expect(screen.getByLabelText("What should the questions cover?")).toBeInTheDocument();
      } else {
        expect(document.getElementById("composer-question-text")).toBeInTheDocument();
      }
      expect(generate).not.toHaveBeenCalled();
      expect(saved).toEqual([]);
    },
  );

  it("reopens the same method and switches methods without losing Details", async () => {
    renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: /Write it myself/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Hard/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Back$/ }));
    expect(screen.getByRole("button", { name: /Write it myself/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Write it myself/ }));
    expect(screen.getByRole("radio", { name: /Hard/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /^Back$/ }));
    fireEvent.click(screen.getByRole("button", { name: /Generate with AI/ }));
    expect(screen.getByRole("radio", { name: /Hard/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("What should the questions cover?")).toBeInTheDocument();
  });
});

describe("generation save integration", () => {
  it("saves generated drafts with a null topic in a course without topics", async () => {
    localStorage.clear();
    vi.mocked(courseService.getCourseTopics).mockResolvedValue([]);
    renderComposer();
    fireEvent.click(await screen.findByRole("button", { name: /Generate with AI/ }));
    await screen.findByText(/No topics yet/);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(screen.getByLabelText("What should the questions cover?"), {
      target: { value: "General programming" },
    });
    fireEvent.click(screen.getByRole("button", { name: "More questions" }));
    fireEvent.click(screen.getByRole("button", { name: "Generate" }));
    await screen.findByText("Second?");
    expect(generate.mock.calls[0]?.[0]).toMatchObject({ topicIds: [] });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(createdTopics).toEqual([null, null]);
  });

  it("removes a discarded question and never sends it to the save API", async () => {
    await start();
    fireEvent.click(screen.getByRole("button", { name: "Discard draft 1" }));
    expect(screen.queryByText("First?")).toBeNull();
    expect(screen.getByText("Second?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].questionText).toBe("Second?");
    expect(screen.queryByRole("list", { name: "Generated drafts" })).toBeNull();
    expect(screen.getByRole("button", { name: "Generate" })).toBeEnabled();
  });

  it("removes only selected questions, preserves approval choices and saves the rest on exit", async () => {
    await start();
    fireEvent.click(screen.getByRole("checkbox", { name: "Keep draft 2" }));
    fireEvent.click(screen.getByRole("radio", { name: "Reviewed" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Share with other EduAI tools" }));
    blockWrite = new Promise((resolve) => {
      releaseWrite = resolve;
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Keep draft 2" })).toBeDisabled();
    releaseWrite!();
    await waitFor(() => expect(screen.queryByText("First?")).toBeNull());
    expect(screen.getByText("Second?")).toBeInTheDocument();
    expect(screen.queryByText("Question bank destination")).toBeNull();
    expect(saved).toEqual([
      expect.objectContaining({
        questionText: "First?",
        isAiGenerated: true,
        isDraft: false,
        shareWithExtensions: true,
      }),
    ]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Keep draft 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Save and Exit" }));
    await screen.findByText("Question bank destination");
    expect(saved.map((row) => row.questionText)).toEqual(["First?", "Second?"]);
  });

  it.each(["Save", "Save and Exit"])("%s preserves a failed question for retry", async (action) => {
    await start();
    failNextVariant = true;
    fireEvent.click(screen.getByRole("button", { name: action }));
    await screen.findByText(/Save unavailable/);
    expect(screen.getByText("First?")).toBeInTheDocument();
    expect(screen.getByText("Second?")).toBeInTheDocument();
    expect(saved).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(saved).toHaveLength(2));
    expect(saved.map((row) => row.questionText)).toEqual(["First?", "Second?"]);
  });
});
