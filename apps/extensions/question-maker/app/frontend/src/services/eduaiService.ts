/**
 * Frontend wrapper around AI service endpoints for chat, question generation, course/topics, and model list.
 * Passes through provider API keys as needed and returns typed results.
 */
import { termLabelLong, type AiServiceStatusPair, type HistoryPayload } from "@eduai/ui";
import api from "./api";
import { streamQuestionGeneration, type GenerationStreamOptions } from "./questionGenerationStream";
import {
  apiKeyStorage,
  type AIProvider,
  type CampusProvider,
  type ProviderApiKeys,
} from "./apiKeyStorage";
import { FALLBACK_GENERATION_MODEL } from "../utils/aiModels";

/** Body of `POST /api/eduai/test-api-key`: the keys to probe, and which provider to force. */
type TestApiKeyBody = { apiKeys: ProviderApiKeys; provider?: CampusProvider };

export interface EduAIMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface EduAIChatRequest {
  messages: EduAIMessage[];
  model?: string;
  apiKeys?: ProviderApiKeys;
  /** QM numeric course id — preferred access path (#1362). */
  courseId?: number | string;
  courseCode?: string;
  streaming?: boolean;
}

export interface EduAIChatResponse {
  success: boolean;
  data: any;
  course: {
    id: number;
    name: string;
    code: string;
  };
}

export interface EduAIQuestionGenerationRequest {
  questionType?: "MCQ" | "SA" | "LA";
  /** QM topic IDs used to retrieve only their linked course files. */
  topicIds?: string[] | null;
  prompt: string;
  /** QM numeric course id — preferred access path (#1362). */
  courseId?: number | string;
  courseCode?: string;
  model?: string;
  apiKeys?: ProviderApiKeys;
  numQuestions?: number;
  difficultyDistribution?: {
    easy: number;
    medium: number;
    hard: number;
  };
  reasoningDistribution?: {
    factual: number;
    analytical: number;
    application: number;
  };
  /** When set (2–26), MCQ outputs must use exactly this many choices (variant parity with originals). */
  mcqRequiredChoiceCount?: number;
}

export interface EduAIQuestionGenerationResponse {
  success: boolean;
  error?: string;
  code?: string;
  data: {
    questions: Array<{
      content: string;
      description?: string;
      difficulty: "easy" | "medium" | "hard";
      reasoning_level: "factual" | "analytical" | "application";
      bloom_level: "remember" | "understand" | "apply" | "analyze" | "evaluate" | "create";
      type: "MCQ" | "SA" | "LA";
      answer?: string;
      choices?: Array<{ letter: string; text: string }>;
      primary_topic_id?: string | number | null;
      secondary_topic_ids?: Array<string | number>;
      /** Phrase that may cite a figure/table students cannot see (#2295). */
      figure_reference?: string;
    }>;
    count: number;
    requested?: number;
    incomplete?: boolean;
    course: {
      id: number;
      name: string;
      code: string;
    };
  };
}

export interface EduAIModelOption {
  id: string;
  label: string;
  provider: string;
  description?: string;
}

export interface EduAICourseOption {
  id: string;
  code: string;
  name: string;
  description?: string;
  term?: string;
  year?: number;
}

export interface EduAITopicOption {
  id: string;
  name: string;
}

/** Shown when Core course list is unreachable (offline / auth). */
const FALLBACK_COURSE_OPTIONS: EduAICourseOption[] = [
  {
    id: "fallback-cosc211",
    code: "COSC 211",
    name: "Machine Architecture",
    description: "Offline fallback — link courses from your profile when Core is available.",
  },
  {
    id: "fallback-cosc121",
    code: "COSC 121",
    name: "Computer Programming II",
    description: "Offline fallback — link courses from your profile when Core is available.",
  },
];

/** Legacy mock topics — only used when Core topic fetch fails. */
// A `Map` because the key is a course code off the request: a course with no
// mock topics answers with `undefined`, which the caller turns into an empty list.
const FALLBACK_TOPICS_BY_CODE = new Map<string, EduAITopicOption[]>([
  [
    "COSC211",
    [
      { id: "fallback-1", name: "Instruction Set Architectures" },
      { id: "fallback-2", name: "Pipeline Design" },
    ],
  ],
  [
    "COSC121",
    [
      { id: "fallback-1", name: "Object-Oriented Design" },
      { id: "fallback-2", name: "Data Structures Fundamentals" },
    ],
  ],
]);

export interface EduAITestResponse {
  success: boolean;
  message?: string;
  error?: string;
  configured: boolean;
  /** Which provider path was validated: a cloud provider or campus (`vllm` / legacy `ollama`). */
  provider?: AIProvider | CampusProvider;
  /**
   * HTTP status of the underlying response, present whenever the server
   * returned a body alongside a non-2xx status (e.g. 401/403 for a rejected
   * key). Absent on success. Lets callers (save-time validation) tell a
   * provider-auth rejection apart from a generic failure.
   */
  statusCode?: number;
}

class EduAIService {
  /** Sends a chat message to the AI service with course context. */
  async chat(request: EduAIChatRequest): Promise<EduAIChatResponse> {
    const response = await api.post("/api/eduai/chat", request);
    return response.data;
  }

  /**
   * Generates questions via the AI service with the provided course/prompt/model settings.
   *
   * A provider-auth failure (401/403) here means the cached save-time verdict
   * lied — the key looked valid when saved but has since been revoked or
   * expired upstream. That invalidation is handled centrally by the shared
   * `api` client's response interceptor (`services/api.ts`,
   * `invalidateProviderKeyOnAuthFailure`) rather than here, so OCR extraction
   * (`questionService.extractQuestionsFromText`) and any future AI call get
   * the same self-correcting behaviour without duplicating this catch block.
   */
  async generateQuestions(
    request: EduAIQuestionGenerationRequest,
    options?: GenerationStreamOptions,
  ): Promise<EduAIQuestionGenerationResponse> {
    if (options) return streamQuestionGeneration(request, options);
    const response = await api.post("/api/eduai/generate-questions", request);
    return response.data;
  }

  /**
   * Tests AI connectivity. Sends the caller's browser-stored provider keys (e.g.
   * Google) so the backend can validate the cloud provider — which works with the
   * user's own key even when the UBC-hosted provider is offline.
   *
   * Pass `overrideApiKeys` to force which path is probed — a populated map
   * forces the cloud provider. Pass `opts.forceProvider` to pin the probe to a
   * specific path (e.g. `'ollama'` for the UBC-hosted provider) so the backend
   * probes it regardless of any server-side cloud key — sending `{}` alone is
   * not enough, since the server would fall back to its own Google key and the
   * UBC chip would never be checked. Used to probe cloud and UBC independently
   * for the status chips.
   */
  async testApiKey(
    overrideApiKeys?: ProviderApiKeys,
    opts?: { forceProvider?: CampusProvider; signal?: AbortSignal },
  ): Promise<EduAITestResponse> {
    // Build the apiKeys payload the backend expects from any locally-stored keys,
    // unless the caller supplied an explicit override.
    let apiKeys: ProviderApiKeys = {};
    if (overrideApiKeys) {
      apiKeys = overrideApiKeys;
    } else {
      try {
        const stored = await apiKeyStorage.getAllApiKeys();
        apiKeys = Object.fromEntries(
          Object.entries(stored).map(([provider, apiKey]) => [
            provider,
            { apiKey, isEnabled: true },
          ]),
        );
      } catch {
        // Ignore key-storage failures — fall back to server-side keys only.
      }
    }

    const body: TestApiKeyBody = { apiKeys };
    if (opts?.forceProvider) body.provider = opts.forceProvider;

    try {
      // Forward the caller's AbortSignal so a status-chip poll can cancel a
      // wedged probe on refresh / unmount / timeout (issue #1551).
      const response = await api.post("/api/eduai/test-api-key", body, { signal: opts?.signal });
      return { ...response.data, configured: response.data.configured ?? true };
    } catch (err: any) {
      // Any status with a server-supplied body is a real answer, not a network
      // failure. Re-throwing everything but 400 made a provider 401 render as
      // "needs UBC wifi/VPN", which is the opposite of diagnostic.
      const data = err?.response?.data;
      if (data instanceof Object) {
        return {
          ...data,
          statusCode: err.response.status,
          configured: data.configured ?? true,
        };
      }
      throw err;
    }
  }

  /**
   * Reads Core's shared AI fleet-status snapshot (issue #764 §QM) via QM's
   * backend proxy (`GET /api/eduai/ai-status`), which forwards only the
   * caller's session cookie to Core. Throws on a non-2xx response (including
   * 401) — the caller (`useAiServicesStatus`) is responsible for translating
   * that into a chip state, since "signed out" and "Core unreachable" render
   * differently.
   */
  async getAiStatus(signal?: AbortSignal): Promise<AiServiceStatusPair> {
    const response = await api.get("/api/eduai/ai-status", { signal });
    return response.data;
  }

  /**
   * 72h AI status history for the UBC chip's history panel, via QM's backend
   * proxy (`GET /api/eduai/ai-status/history`). Same auth/error contract as
   * `getAiStatus`.
   */
  async getAiStatusHistory(signal?: AbortSignal): Promise<HistoryPayload> {
    const response = await api.get("/api/eduai/ai-status/history", { signal });
    return response.data;
  }

  /**
   * Fetch available AI models from the AI service
   */
  async listModels(): Promise<EduAIModelOption[]> {
    try {
      const response = await api.get("/api/eduai/ai-models");
      const models = response.data;

      if (!Array.isArray(models) || models.length === 0) {
        console.warn("AI model list empty — check Core session or EDUAI_API_KEY");
        return [];
      }

      return models
        .filter((model: any) => model.isActive !== false)
        .map((model: any) => {
          const provider = model.provider?.name ?? String(model.provider ?? "unknown");
          const modelId = model.modelId;
          return {
            id: `${provider}:${modelId}`,
            label: model.name ?? modelId,
            provider,
            description: model.description,
          };
        });
    } catch (error) {
      console.error("Failed to fetch AI models from the AI service:", error);
      return [];
    }
  }

  /**
   * Retrieve all courses from the AI service via backend proxy.
   * Each unique combination of code, name, term, and year is a separate course.
   */
  async listCourses(): Promise<EduAICourseOption[]> {
    try {
      const response = await api.get("/api/eduai/courses");
      // #1041: the backend now unwraps Core's paginated envelope and hands
      // back a plain course array under `data`.
      const coursesData = response.data.data;

      if (Array.isArray(coursesData)) {
        return coursesData.map((course: any) => ({
          id: course.id,
          code: course.code,
          name: course.name,
          description: course.description || termLabelLong(course.term, course.year),
          term: course.term,
          year: course.year,
        }));
      }

      return [];
    } catch (error) {
      console.error("Failed to fetch courses from the AI service:", error);
      return import.meta.env.DEV ? FALLBACK_COURSE_OPTIONS : [];
    }
  }

  private fallbackTopicsForCode(courseIdOrCode: string, courseCode?: string): EduAITopicOption[] {
    if (!import.meta.env.DEV) {
      return [];
    }
    const codeToMatch = courseCode || courseIdOrCode;
    const normalizedCode = codeToMatch.replace(/\s+/g, "").toUpperCase();
    return FALLBACK_TOPICS_BY_CODE.get(normalizedCode) ?? [];
  }

  /**
   * Fetch topics for a course — tries Core API first, then code-based fallback.
   */
  async listCourseTopics(courseIdOrCode: string, courseCode?: string): Promise<EduAITopicOption[]> {
    const looksLikeCoreId = courseIdOrCode.length > 12 && !courseIdOrCode.includes(" ");
    if (looksLikeCoreId) {
      const coreTopics = await this.listCoreCourseTopics(courseIdOrCode);
      if (coreTopics.length > 0) return coreTopics;
    }

    try {
      const response = await api.get(
        `/api/eduai/courses/${encodeURIComponent(courseIdOrCode)}/topics`,
      );
      const topics = response.data?.data?.topics ?? [];
      if (Array.isArray(topics) && topics.length > 0) {
        return topics.map((topic: { id: string; name: string }) => ({
          id: topic.id,
          name: topic.name,
        }));
      }
    } catch (error) {
      console.warn("Live topic fetch failed, using fallback topics if available:", error);
    }

    return this.fallbackTopicsForCode(courseIdOrCode, courseCode);
  }

  /**
   * Fetch course topics from Core via backend proxy (courseId is a Core CUID).
   */
  async listCoreCourseTopics(coreCourseId: string): Promise<EduAITopicOption[]> {
    try {
      const response = await api.get(`/api/eduai/courses/${coreCourseId}/topics`);
      const topics = response.data?.data?.topics ?? [];
      if (!Array.isArray(topics)) {
        return [];
      }
      return topics.map((topic: { id: string; name: string }) => ({
        id: topic.id,
        name: topic.name,
      }));
    } catch (error) {
      console.error("Failed to fetch Core course topics:", error);
      return this.fallbackTopicsForCode(coreCourseId);
    }
  }

  /**
   * Live: Fetch course topics from the AI service via backend proxy.
   */
  async fetchCourseTopics(courseId: string): Promise<any> {
    const response = await api.get(`/api/eduai/courses/${courseId}/topics`);
    return response.data;
  }

  /**
   * Helper method to create a simple chat message
   */
  createMessage(role: "user" | "assistant" | "system", content: string): EduAIMessage {
    return { role, content };
  }

  /**
   * Helper method to create a question generation request
   */
  createQuestionGenerationRequest(
    prompt: string,
    courseCode: string,
    options: Partial<EduAIQuestionGenerationRequest> = {},
  ): EduAIQuestionGenerationRequest {
    return {
      prompt,
      courseCode,
      model: FALLBACK_GENERATION_MODEL,
      numQuestions: 5,
      difficultyDistribution: { easy: 1, medium: 2, hard: 2 },
      reasoningDistribution: { factual: 40, analytical: 30, application: 30 },
      ...options,
    };
  }

  /**
   * Helper method to create a chat request
   */
  createChatRequest(
    messages: EduAIMessage[],
    courseCode: string,
    options: Partial<EduAIChatRequest> = {},
  ): EduAIChatRequest {
    return {
      messages,
      courseCode,
      model: FALLBACK_GENERATION_MODEL,
      streaming: false,
      ...options,
    };
  }
}

export const eduaiService = new EduAIService();
export default eduaiService;
