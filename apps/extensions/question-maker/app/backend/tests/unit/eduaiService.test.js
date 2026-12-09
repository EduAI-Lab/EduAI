/**
 * Unit tests for the EduAIService singleton (src/services/eduaiService.js).
 *
 * axios is fully mocked so no network is touched; config is mocked so the singleton constructs
 * as "configured". The class is not exported, so the unconfigured branches are exercised by
 * temporarily blanking the instance's apiKey and restoring it afterward.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("axios", () => ({
  default: { post: vi.fn(), get: vi.fn() },
}));

vi.mock("../../src/config/settings.js", () => ({
  config: {
    eduaiApiUrl: "http://eduai.test",
    eduaiApiKey: "test-key-123456",
    eduaiIgnoredCourseCodes: [],
  },
}));

const axios = (await import("axios")).default;
const { config } = await import("../../src/config/settings.js");
const eduaiService = (await import("../../src/services/eduaiService.js")).default;

/** Builds an axios-style error carrying a server response. */
function responseError({ status = 500, statusText = "Internal Server Error", data = {} } = {}) {
  return Object.assign(new Error("Request failed"), {
    response: { status, statusText, data, headers: {} },
    config: { url: "http://eduai.test/api/completion" },
  });
}

/** Builds an axios-style error where the request was sent but no response came back. */
function requestError({ code, message = "no response" } = {}) {
  return Object.assign(new Error(message), {
    request: {},
    code,
    config: {
      url: "http://eduai.test/api/completion",
      baseURL: "http://eduai.test",
      timeout: 60000,
    },
  });
}

function capturedConsoleOutput() {
  return ["log", "warn", "error"]
    .flatMap((method) => console[method].mock.calls)
    .flatMap((call) => call)
    .map((value) => {
      if (typeof value === "string") return value;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })
    .join("\n");
}

beforeEach(() => {
  vi.clearAllMocks();
  config.eduaiIgnoredCourseCodes = [];
  config.eduaiProbeCourseId = "";
  config.eduaiProbeCourseCode = "";
  eduaiService.apiKey = "test-key-123456";
  eduaiService.baseURL = "http://eduai.test";
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("isConfigured", () => {
  it("is true when an API key is present", () => {
    expect(eduaiService.isConfigured()).toBe(true);
  });

  it("is true when base URL is set even if the API key is blank", () => {
    eduaiService.apiKey = "";
    expect(eduaiService.isConfigured()).toBe(true);
  });

  it("is false when the base URL is blank", () => {
    eduaiService.baseURL = "";
    expect(eduaiService.isConfigured()).toBe(false);
  });
});

describe("chat", () => {
  it("never logs completion content returned by Core", async () => {
    const contentCanary = "AUDIT_MODEL_CONTENT_CANARY_7f45a2";
    axios.post.mockResolvedValue({ status: 200, data: { content: contentCanary } });

    await eduaiService.chat({ messages: [{ role: "user", content: "hello" }] });

    expect(capturedConsoleOutput()).not.toContain(contentCanary);
  });

  it("does not expose response bodies, headers, or stable-error canaries", async () => {
    const bodyCanary = "AUDIT_RESPONSE_BODY_CANARY_b19c0e";
    const authCanary = "AUDIT_RESPONSE_AUTH_CANARY_82e711";
    const cookieCanary = "AUDIT_RESPONSE_COOKIE_CANARY_13ec50";
    const correlationId = "core-request-7d1ec9";
    axios.post.mockRejectedValue(
      Object.assign(new Error("Request failed"), {
        response: {
          status: 502,
          statusText: `Bad Gateway ${bodyCanary}`,
          data: { error: bodyCanary, prompt: `student-${bodyCanary}` },
          headers: {
            authorization: `Bearer ${authCanary}`,
            "set-cookie": `session=${cookieCanary}`,
            "x-request-id": correlationId,
          },
        },
      }),
    );

    const thrown = await eduaiService.chat({ messages: [] }).catch((error) => error);
    const output = `${capturedConsoleOutput()}\n${thrown.message}`;

    expect(output).not.toContain(bodyCanary);
    expect(output).not.toContain(authCanary);
    expect(output).not.toContain(cookieCanary);
    expect(capturedConsoleOutput()).toContain(correlationId);
    const failureLog = console.error.mock.calls.find(
      ([event]) => event === "[EduAI] completion response failed",
    );
    expect(failureLog?.[1]).toMatchObject({
      status: 502,
      correlationId,
      elapsedMs: expect.any(Number),
    });
    expect(Object.keys(failureLog?.[1] ?? {}).sort()).toEqual([
      "correlationId",
      "elapsedMs",
      "status",
    ]);
  });

  it("does not serialize raw Axios request/config data or transport messages", async () => {
    const requestCanary = "AUDIT_RAW_REQUEST_CANARY_d89444";
    const configCanary = "AUDIT_CONFIG_SECRET_CANARY_cba290";
    const cookieCanary = "AUDIT_REQUEST_COOKIE_CANARY_2057fb";
    axios.post.mockRejectedValue(
      Object.assign(new Error(`connect failed ${requestCanary}`), {
        code: "ECONNREFUSED",
        request: {
          rawHeaders: ["Authorization", `Bearer ${requestCanary}`],
          config: {
            headers: { cookie: `session=${cookieCanary}` },
            data: { systemPrompt: configCanary },
          },
        },
        config: {
          url: "http://eduai.test/api/completion",
          method: "post",
          timeout: 60000,
          headers: { authorization: `Bearer ${configCanary}` },
          data: { messages: [{ content: requestCanary }] },
        },
      }),
    );

    const thrown = await eduaiService.chat({ messages: [] }).catch((error) => error);
    const output = `${capturedConsoleOutput()}\n${thrown.message}`;

    expect(output).not.toContain(requestCanary);
    expect(output).not.toContain(configCanary);
    expect(output).not.toContain(cookieCanary);
    const failureLog = console.error.mock.calls.find(
      ([event]) => event === "[EduAI] completion request failed",
    );
    expect(failureLog?.[1]).toMatchObject({
      code: "ECONNREFUSED",
      elapsedMs: expect.any(Number),
      timeoutMs: 60000,
    });
    expect(Object.keys(failureLog?.[1] ?? {}).sort()).toEqual(["code", "elapsedMs", "timeoutMs"]);
  });

  it("throws when neither a session cookie nor a service key is available", async () => {
    eduaiService.apiKey = "";
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/not configured/i);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it("posts to /api/completion and returns the response body", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "hello" } });

    const out = await eduaiService.chat({
      messages: [
        { role: "system", content: "You generate questions." },
        { role: "user", content: "hi" },
      ],
      courseCode: "CS 101",
      courseId: "cuid-core-cs101",
      cookie: "__Secure-better-auth.session_token=abc",
    });

    expect(out).toEqual({ content: "hello" });
    const [url, payload, opts] = axios.post.mock.calls[0];
    expect(url).toBe("http://eduai.test/api/completion");
    expect(payload.systemPrompt).toBe("You generate questions.");
    expect(payload.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(payload.courseCode).toBe("CS 101");
    expect(payload.courseId).toBe("cuid-core-cs101");
    // Core's requireServiceKey guard expects Authorization: Bearer (not x-api-key).
    // The caller's session cookie is forwarded alongside it (#1684 review):
    // QM sends `__core_stored__` for a Core-owned key, and Core needs the
    // cookie to resolve `userId` and read that user's encrypted key back —
    // the service key alone authorizes the request but carries no identity.
    expect(opts.headers["Authorization"]).toBe("Bearer test-key-123456");
    expect(opts.headers.cookie).toBe("__Secure-better-auth.session_token=abc");
    expect(opts.headers["x-api-key"]).toBeUndefined();
    expect(opts.timeout).toBe(60000);
  });

  it("passes the shared deadline signal into Axios and aborts the in-flight call", async () => {
    vi.useFakeTimers();
    let capturedOptions;
    axios.post.mockImplementation((_url, _payload, options) => {
      capturedOptions = options;
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          "abort",
          () => {
            reject(Object.assign(new Error("canceled"), { code: "ERR_CANCELED", request: {} }));
          },
          { once: true },
        );
      });
    });

    const deadlineAt = Date.now() + 90_000;
    const pending = eduaiService.chat({
      messages: [{ role: "user", content: "wait" }],
      timeoutMs: 120_000,
      deadlineAt,
    });
    const rejection = expect(pending).rejects.toMatchObject({
      statusCode: 504,
      code: "QM_AI_OPERATION_DEADLINE",
    });

    await vi.advanceTimersByTimeAsync(89_999);
    expect(capturedOptions.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await rejection;
    expect(capturedOptions.signal.aborted).toBe(true);
    vi.useRealTimers();
  });

  it("omits courseId from the payload when it is not provided", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "ok" } });
    await eduaiService.chat({ messages: [], courseCode: "BIO 101" });
    const payload = axios.post.mock.calls[0][1];
    expect(payload.courseCode).toBe("BIO 101");
    expect(payload).not.toHaveProperty("courseId");
  });

  it("posts user messages and elevates system role into top-level systemPrompt", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "hello" } });

    await eduaiService.chat({
      messages: [
        { role: "system", content: "Return JSON only" },
        { role: "user", content: "hi" },
      ],
      courseCode: "CS 101",
      cookie: "__Secure-better-auth.session_token=abc",
    });

    const [, payload, opts] = axios.post.mock.calls[0];
    expect(payload.systemPrompt).toBe("Return JSON only");
    expect(payload.messages).toEqual([{ role: "user", content: "hi" }]);
    expect(payload.streaming).toBe(false);
    expect(payload.routingContext).toEqual({
      feature: "question-maker",
      jobType: "background",
    });
    // The service key is the primary credential, but the session cookie still
    // rides along so Core can resolve the caller's identity for a Core-owned
    // provider key (#1684 review) — it is not merely a fallback here.
    expect(opts.headers.Authorization).toBe("Bearer test-key-123456");
    expect(opts.headers.cookie).toBe("__Secure-better-auth.session_token=abc");
  });

  it("sends only the Bearer service key when no cookie is present", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "hello" } });

    await eduaiService.chat({
      messages: [{ role: "user", content: "hi" }],
      courseCode: "CS 101",
    });

    const [, , opts] = axios.post.mock.calls[0];
    expect(opts.headers.Authorization).toBe("Bearer test-key-123456");
    expect(opts.headers.cookie).toBeUndefined();
  });

  it("honors an explicit timeoutMs override", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { message: "ok" } });
    await eduaiService.chat({ messages: [], timeoutMs: 5000 });
    expect(axios.post.mock.calls[0][2].timeout).toBe(5000);
  });

  it("translates a server error response without relaying its body", async () => {
    axios.post.mockRejectedValue(responseError({ status: 502, data: { error: "upstream down" } }));
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/^EduAI API error \(502\)$/);
  });

  it("reports a timeout when the request aborts (ECONNABORTED)", async () => {
    axios.post.mockRejectedValue(
      requestError({ code: "ECONNABORTED", message: "timeout of 60000ms exceeded" }),
    );
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/timed out/i);
  });

  it("reports an unreachable server (ECONNREFUSED)", async () => {
    axios.post.mockRejectedValue(requestError({ code: "ECONNREFUSED" }));
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/unreachable/i);
  });

  it("reports a reset connection (ECONNRESET)", async () => {
    axios.post.mockRejectedValue(requestError({ code: "ECONNRESET" }));
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/connection was reset/i);
  });

  it("reports a generic coded request failure", async () => {
    axios.post.mockRejectedValue(requestError({ code: "EPIPE" }));
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/EPIPE/);
  });

  it("wraps an error with neither response nor request", async () => {
    axios.post.mockRejectedValue(new Error("boom"));
    await expect(eduaiService.chat({ messages: [] })).rejects.toThrow(/^EduAI API error$/);
  });
});

describe("generateQuestions", () => {
  const baseParams = { prompt: "cells", courseCode: "BIO 101" };

  it("retains the shared 30s default for callers without a generation override", async () => {
    axios.post.mockResolvedValueOnce({
      data: { content: [{ content: "Q?", type: "SA", answer: "A" }] },
    });
    await eduaiService.generateQuestions(baseParams);
    expect(axios.post.mock.calls[0][2].timeout).toBe(30_000);
  });

  it("honors a smaller caller timeout instead of the longer generation budget", async () => {
    axios.post.mockResolvedValueOnce({
      data: { content: [{ content: "Q?", type: "SA", answer: "A" }] },
    });
    await eduaiService.generateQuestions({
      ...baseParams,
      timeoutMs: 5_000,
      deadlineAt: Date.now() + 240_000,
    });
    expect(axios.post.mock.calls[0][2].timeout).toBe(5_000);
  });

  it.each(["expired", "aborted"])(
    "does not start a provider call when the operation is %s",
    async (state) => {
      const controller = new AbortController();
      if (state === "aborted") controller.abort();
      await expect(
        eduaiService.generateQuestions({
          ...baseParams,
          timeoutMs: 120_000,
          deadlineAt: Date.now() + (state === "expired" ? -1 : 240_000),
          signal: controller.signal,
        }),
      ).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
      expect(axios.post).not.toHaveBeenCalled();
    },
  );

  it("bounds JSON repair by the remaining operation time", async () => {
    vi.useFakeTimers();
    try {
      axios.post
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              setTimeout(() => resolve({ data: { content: "invalid JSON" } }), 100_000);
            }),
        )
        .mockImplementationOnce(
          (_url, _payload, options) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () => reject(new Error("aborted")), {
                once: true,
              });
            }),
        );
      const result = eduaiService.generateQuestions({
        ...baseParams,
        timeoutMs: 120_000,
        deadlineAt: Date.now() + 140_000,
      });
      const rejection = expect(result).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
      await vi.advanceTimersByTimeAsync(100_000);
      expect(axios.post).toHaveBeenCalledTimes(2);
      expect(axios.post.mock.calls[0][2].timeout).toBe(120_000);
      expect(axios.post.mock.calls[1][2].timeout).toBe(40_000);
      await vi.advanceTimersByTimeAsync(40_000);
      await rejection;
      const log = console.error.mock.calls.find(([message]) =>
        message.includes("generateQuestions failed"),
      );
      expect(log[1]).toMatchObject({
        failureReason: "operation_deadline",
        attemptCount: 2,
        timeoutMs: 40_000,
        elapsedMs: 140_000,
      });
      expect(axios.post).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start JSON repair after the shared deadline expires", async () => {
    vi.useFakeTimers();
    try {
      const deadlineAt = Date.now() + 240_000;
      axios.post.mockImplementationOnce(async () => {
        vi.setSystemTime(deadlineAt);
        return { data: { content: "invalid JSON" } };
      });
      await expect(
        eduaiService.generateQuestions({ ...baseParams, timeoutMs: 120_000, deadlineAt }),
      ).rejects.toMatchObject({ code: "QM_AI_OPERATION_DEADLINE" });
      expect(axios.post).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sanitizes a model URL and keeps prompts, keys, and responses out of diagnostic logs", async () => {
    const canary = "GENERATION_SECRET_CANARY";
    axios.post.mockResolvedValueOnce({
      data: { content: [{ content: canary, type: "SA", answer: canary }] },
    });
    await eduaiService.generateQuestions({
      ...baseParams,
      prompt: canary,
      model: `https://example.test/${canary}`,
      apiKeys: { openai: { apiKey: canary, isEnabled: true } },
      timeoutMs: 120_000,
    });
    const log = console.log.mock.calls.find(([message]) =>
      message.includes("generateQuestions success"),
    );
    expect(log[1]).toMatchObject({
      model: "unknown",
      count: 1,
      attemptCount: 1,
      timeoutMs: 120_000,
    });
    expect(capturedConsoleOutput()).not.toContain(canary);
  });

  it("allows a slow generation response beyond the old 30-second timeout", async () => {
    vi.useFakeTimers();
    try {
      axios.post.mockImplementationOnce(
        (_url, _body, options) =>
          new Promise((resolve, reject) => {
            options.signal.addEventListener("abort", () => reject(new Error("aborted")), {
              once: true,
            });
            setTimeout(
              () =>
                resolve({
                  data: { content: JSON.stringify([{ content: "Q?", answer: "A", type: "SA" }]) },
                }),
              45_000,
            );
          }),
      );
      const result = eduaiService.generateQuestions({
        ...baseParams,
        timeoutMs: 120_000,
        deadlineAt: Date.now() + 240_000,
      });
      await vi.advanceTimersByTimeAsync(45_000);
      expect(await result).toHaveLength(1);
      expect(axios.post.mock.calls[0][2].timeout).toBe(120_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [120_000, 240_000, "provider_timeout", 120_000],
    [120_000, 40_000, "operation_deadline", 40_000],
  ])(
    "logs the effective failure boundary for %i/%i budgets",
    async (timeoutMs, deadlineMs, failureReason, effectiveMs) => {
      vi.useFakeTimers();
      try {
        axios.post.mockImplementationOnce(
          (_url, _body, options) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener(
                "abort",
                () => reject(new Error("secret-provider-message")),
                { once: true },
              );
            }),
        );
        const result = eduaiService.generateQuestions({
          ...baseParams,
          model: "vllm:qwen3.8-27b-instruct",
          numQuestions: 5,
          timeoutMs,
          deadlineAt: Date.now() + deadlineMs,
        });
        const rejection = expect(result).rejects.toMatchObject({
          code: "QM_AI_OPERATION_DEADLINE",
          statusCode: 504,
        });
        await vi.advanceTimersByTimeAsync(effectiveMs);
        await rejection;
        expect(axios.post).toHaveBeenCalledTimes(1);
        const log = console.error.mock.calls.find(([message]) =>
          message.includes("generateQuestions failed"),
        );
        expect(log[1]).toMatchObject({
          model: "vllm:qwen3.8-27b-instruct",
          count: 5,
          elapsedMs: effectiveMs,
          timeoutMs: effectiveMs,
          attemptCount: 1,
          failureReason,
        });
        expect(capturedConsoleOutput()).not.toContain("secret-provider-message");
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("includes the selected file passages in the actual completion request", async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: {
        content: JSON.stringify([
          {
            content: "What is a tree?",
            type: "SA",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "An acyclic connected graph",
          },
        ]),
      },
    });
    await eduaiService.generateQuestions({
      ...baseParams,
      numQuestions: 1,
      materialSources: [
        {
          id: "linked-file",
          title: "Trees.pdf",
          topicIds: ["trees"],
          text: "A tree is an acyclic connected graph.",
        },
      ],
    });
    const payload = axios.post.mock.calls[0][1];
    expect(payload.systemPrompt).toContain(
      "grounded in the supplied selected-topic course file passages",
    );
    expect(payload.messages[0].content).toContain("Trees.pdf");
    expect(payload.messages[0].content).toContain("A tree is an acyclic connected graph.");
  });

  it("enforces prompt and count budgets at the service boundary", async () => {
    const oversizedPrompt = "x".repeat(12_001);

    await expect(
      eduaiService.generateQuestions({
        ...baseParams,
        prompt: oversizedPrompt,
      }),
    ).rejects.toMatchObject({ status: 413, code: "QM_PROMPT_TOO_LARGE" });

    await expect(
      eduaiService.generateQuestions({
        ...baseParams,
        numQuestions: 51,
      }),
    ).rejects.toMatchObject({ status: 400, code: "QM_QUESTION_COUNT_TOO_LARGE" });

    expect(axios.post).not.toHaveBeenCalled();
  });

  it("does not start a JSON repair call after an upstream 429", async () => {
    axios.post.mockRejectedValueOnce(
      responseError({
        status: 429,
        data: { error: "provider body api_key=must-not-leak" },
      }),
    );

    await expect(eduaiService.generateQuestions(baseParams)).rejects.toMatchObject({
      statusCode: 429,
    });
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it("never logs malformed model content during the JSON repair path", async () => {
    const firstCanary = "AUDIT_GENERATION_PREVIEW_CANARY_640eaf";
    const repairCanary = "AUDIT_REPAIR_PREVIEW_CANARY_4a05c1";
    axios.post
      .mockResolvedValueOnce({ status: 200, data: { content: firstCanary } })
      .mockResolvedValueOnce({ status: 200, data: { content: repairCanary } });

    await expect(eduaiService.generateQuestions(baseParams)).rejects.toThrow();

    expect(capturedConsoleOutput()).not.toContain(firstCanary);
    expect(capturedConsoleOutput()).not.toContain(repairCanary);
    const failureLog = console.error.mock.calls.find(([message]) =>
      message.includes("generateQuestions failed"),
    );
    expect(failureLog[1]).toMatchObject({ attemptCount: 2, failureReason: "malformed_json" });
  });

  describe("figure references (#2295)", () => {
    const question = (content) => ({
      content,
      description: "d",
      difficulty: "easy",
      reasoning_level: "factual",
      type: "SA",
      answer: "a",
    });

    it("asks for self-contained questions and drops ones citing unseen figures", async () => {
      axios.post.mockResolvedValue({
        status: 200,
        data: {
          content: [
            question("What does the program in Figure 2.1 print?"),
            question("What does `if (55 >= 50)` evaluate to?"),
          ],
        },
      });

      const out = await eduaiService.generateQuestions(baseParams);

      expect(JSON.stringify(axios.post.mock.calls[0][1])).toContain("self-contained");
      expect(out.map((q) => q.content)).toEqual(["What does `if (55 >= 50)` evaluate to?"]);
    });

    it("keeps weak matches but flags them for review", async () => {
      axios.post.mockResolvedValue({
        status: 200,
        data: {
          content: [
            question("Using the table below, find the max."),
            question("Run Dijkstra on the following graph: A-B (4), B-C (1)."),
          ],
        },
      });

      const out = await eduaiService.generateQuestions(baseParams);

      expect(out.map((q) => q.figure_reference)).toEqual(["table below", undefined]);
    });

    it("fails rather than return only figure-dependent questions", async () => {
      axios.post.mockResolvedValue({
        status: 200,
        data: { content: [question("Using the diagram above, find the max.")] },
      });
      await expect(eduaiService.generateQuestions(baseParams)).rejects.toThrow();
    });

    it("keeps extracted questions as written when the caller overrides the prompt", async () => {
      axios.post.mockResolvedValue({
        status: 200,
        data: { content: [question("Refer to Figure 3. Name the root node.")] },
      });
      const out = await eduaiService.generateQuestions({
        ...baseParams,
        systemPromptOverride: "Extract questions.",
        userPromptOverride: "Source",
      });
      expect(out).toHaveLength(1);
    });
  });

  it("throws when prompt is missing, or both courseCode and courseId are missing", async () => {
    await expect(eduaiService.generateQuestions({ prompt: "x" })).rejects.toThrow(/required/i);
    await expect(eduaiService.generateQuestions({ courseCode: "BIO 101" })).rejects.toThrow(
      /required/i,
    );
  });

  it("accepts courseId without courseCode", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "Q?",
            description: "d",
            difficulty: "easy",
            reasoning_level: "factual",
            type: "SA",
            answer: "a",
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions({ prompt: "cells", courseId: "cuid-core" });
    expect(out).toHaveLength(1);
    expect(axios.post.mock.calls[0][1].courseId).toBe("cuid-core");
    expect(axios.post.mock.calls[0][1]).not.toHaveProperty("courseCode");
    expect(axios.post.mock.calls[0][2].timeout).toBeGreaterThan(0);
  });

  it("normalizes a plain array of SA questions", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "Q?",
            description: "d",
            difficulty: "easy",
            reasoning_level: "factual",
            type: "SA",
            answer: "a",
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions({ prompt: "cells", courseId: "cuid-core" });
    expect(out).toHaveLength(1);
    expect(axios.post.mock.calls[0][1].courseId).toBe("cuid-core");
    expect(axios.post.mock.calls[0][1]).not.toHaveProperty("courseCode");
  });

  it("normalizes a plain array of SA questions", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "  What is a cell?  ",
            description: "Defn",
            difficulty: "easy",
            reasoning_level: "factual",
            type: "SA",
            answer: " the basic unit ",
          },
        ],
      },
    });

    const out = await eduaiService.generateQuestions(baseParams);
    expect(out).toHaveLength(1);
    expect(out[0].content).toBe("What is a cell?");
    expect(out[0].type).toBe("SA");
    expect(out[0].answer).toBe("the basic unit");
    expect(out[0].choices).toBeNull();
  });

  it("caps normalized provider output at the requested question count", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: Array.from({ length: 5 }, (_, index) => ({
          content: `Question ${index + 1}`,
          description: "d",
          difficulty: "easy",
          reasoning_level: "factual",
          type: "SA",
          answer: "a",
        })),
      },
    });

    const out = await eduaiService.generateQuestions({ ...baseParams, numQuestions: 2 });

    expect(out).toHaveLength(2);
    expect(out.map((question) => question.content)).toEqual(["Question 1", "Question 2"]);
  });

  it("parses a JSON string response and defaults bad difficulty/reasoning", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: JSON.stringify([
          {
            content: "Q?",
            type: "LA",
            difficulty: "spicy",
            reasoning_level: "vibes",
            answer: "A long answer",
          },
        ]),
      },
    });

    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].difficulty).toBe("medium");
    expect(out[0].reasoning_level).toBe("factual");
    expect(out[0].type).toBe("LA");
  });

  it("extracts a JSON array embedded in surrounding prose", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content:
          'Sure! Here you go: [{"content":"Q?","type":"SA","difficulty":"hard","reasoning_level":"analytical","answer":"yes"}] done',
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].difficulty).toBe("hard");
  });

  it("ignores CUID-like markdown citations instead of throwing SyntaxError", async () => {
    // Old greedy /(\[[\s\S]*\])/ matched [mr68fk2hgh…] and JSON.parse threw
    // "Unexpected token 'm'". Valid question array still follows in the prose.
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content:
          "Based on context [mr68fk2hghxyz] here is the item:\n" +
          '[{"content":"What is binary?","type":"SA","difficulty":"easy","reasoning_level":"factual","answer":"base 2"}]',
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out).toHaveLength(1);
    expect(out[0].content).toBe("What is binary?");
  });

  it("retries with a JSON-only repair when the first reply is prose only", async () => {
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: {
          content:
            "Based on the provided context, here is a multiple-choice question about rockets...",
        },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          content: JSON.stringify([
            {
              content: "What fuels a rocket?",
              type: "SA",
              difficulty: "easy",
              reasoning_level: "factual",
              answer: "propellant",
            },
          ]),
        },
      });

    const out = await eduaiService.generateQuestions(baseParams);
    expect(out).toHaveLength(1);
    expect(out[0].content).toBe("What fuels a rocket?");
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  it("unwraps a { questions: [...] } envelope", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: {
          questions: [
            {
              content: "Q?",
              type: "SA",
              difficulty: "easy",
              reasoning_level: "factual",
              answer: "a",
            },
          ],
        },
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out).toHaveLength(1);
  });

  it("does not relay a model-reported reason from an error object", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: { content: { error: true, reason: "topic not covered" } },
    });
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toThrow(
      /^EduAI question generation failed$/,
    );
  });

  it("keeps the transport code so callers can name the cause (#1763)", async () => {
    axios.post.mockRejectedValue(requestError({ code: "ECONNREFUSED" }));
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toMatchObject({
      message: "EduAI question generation failed",
      transportCode: "ECONNREFUSED",
    });
  });

  it("keeps the credential reason code so callers can name the cause (#1763)", async () => {
    axios.post.mockRejectedValue(
      responseError({ status: 401, data: { error: "Invalid API key for provider" } }),
    );
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toMatchObject({
      reasonCode: "PROVIDER_API_KEY_REQUIRED",
      statusCode: 401,
    });
  });

  it("tags an unparseable reply as malformed JSON (#1763)", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "sorry, no JSON today" } });
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toMatchObject({
      reasonCode: "PROVIDER_MALFORMED_JSON",
    });
  });

  it("throws when the parsed response is not a question array", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: { foo: "bar" } } });
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toThrow(/generation failed/i);
  });

  it("repairs a letter-only long answer and keeps the written response", async () => {
    const content = "Explain what a Python for loop does with a list.";
    const answer = "It visits each element of the list in order and runs the body for each one.";
    axios.post
      .mockResolvedValueOnce({
        status: 200,
        data: { content: JSON.stringify([{ type: "LA", content, answer: "A" }]) },
      })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          content: JSON.stringify([
            { type: "MCQ", content: "Pick the output.", answer: "A", choices: ["A", "B"] },
            {
              type: "Long Answer",
              content,
              answer,
              difficulty: "hard",
              reasoning_level: "factual",
            },
          ]),
        },
      });

    const result = await eduaiService.generateQuestions({
      ...baseParams,
      prompt: "for loop",
      model: "vllm:qwen3.5-2b-instruct",
      questionType: "LA",
      numQuestions: 1,
      difficultyDistribution: { easy: 0, medium: 1, hard: 0 },
      reasoningDistribution: { factual: 0, analytical: 100, application: 0 },
    });

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      content,
      answer,
      type: "LA",
      difficulty: "medium",
      reasoning_level: "analytical",
    });
    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(axios.post.mock.calls[0][1].systemPrompt).toContain('"type": "LA"');
    expect(axios.post.mock.calls[0][1].systemPrompt).toContain("Write at medium difficulty.");
    expect(axios.post.mock.calls[0][1].systemPrompt).toContain("Use analytical reasoning.");
    expect(axios.post.mock.calls[1][1].systemPrompt).toContain("full written explanation");
  });

  it("accepts the 2B model's wrapped singleton with a question text alias", async () => {
    axios.post.mockResolvedValueOnce({
      status: 200,
      data: {
        content: JSON.stringify({
          questions: {
            question: "What is a tree?",
            type: "SA",
            answer: "A connected acyclic graph",
          },
        }),
      },
    });
    const result = await eduaiService.generateQuestions({
      ...baseParams,
      model: "vllm:qwen3.5-2b-instruct",
      numQuestions: 1,
    });
    expect(result[0].content).toBe("What is a tree?");
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  it("repairs a 2B reply that is valid JSON with the wrong schema once", async () => {
    axios.post
      .mockResolvedValueOnce({ status: 200, data: { content: '{"answer":"no question"}' } })
      .mockResolvedValueOnce({
        status: 200,
        data: {
          content: JSON.stringify([
            { question_text: "What is a tree?", type: "SA", answer: "A connected acyclic graph" },
          ]),
        },
      });
    const result = await eduaiService.generateQuestions({
      ...baseParams,
      model: "vllm:qwen3.5-2b-instruct",
      numQuestions: 1,
    });
    expect(result[0].content).toBe("What is a tree?");
    expect(axios.post).toHaveBeenCalledTimes(2);
    expect(axios.post.mock.calls[1][1].systemPrompt).toContain('question text under "content"');
  });

  it("throws when no valid questions survive normalization", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: { content: [{ description: "no content field" }] },
    });
    await expect(eduaiService.generateQuestions(baseParams)).rejects.toThrow(/generation failed/i);
  });

  it("normalizes MCQ choices given as an object map and reduces the answer to a letter", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "Pick one",
            type: "MCQ",
            difficulty: "easy",
            reasoning_level: "factual",
            choices: { A: "first", B: "second" },
            answer: "B) second",
          },
        ],
      },
    });

    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].type).toBe("MCQ");
    expect(out[0].choices).toEqual([
      { letter: "A", text: "first" },
      { letter: "B", text: "second" },
    ]);
    expect(out[0].answer).toBe("B");
  });

  describe("MCQ answer resolution (#2036)", () => {
    const binaryChoices = [
      { letter: "A", text: "1010" },
      { letter: "B", text: "1100" },
      { letter: "C", text: "1110" },
      { letter: "D", text: "1011" },
    ];

    /** Mocks one generated MCQ over `binaryChoices` with the given answer fields. */
    function mockBinaryMcq(answerFields) {
      axios.post.mockResolvedValue({
        status: 200,
        data: {
          content: [
            {
              content: "What is the binary of decimal 10?",
              type: "MCQ",
              difficulty: "easy",
              reasoning_level: "factual",
              choices: binaryChoices,
              ...answerFields,
            },
          ],
        },
      });
    }

    it("trusts the correct choice text over a letter that points at another option", async () => {
      mockBinaryMcq({ answer: "D", correct_choice_text: "1010" });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0].answer).toBe("A");
    });

    it("matches the correct choice text ignoring case and surrounding whitespace", async () => {
      axios.post.mockResolvedValue({
        status: 200,
        data: {
          content: [
            {
              content: "Which is a mitochondrion's role?",
              type: "MCQ",
              difficulty: "easy",
              reasoning_level: "factual",
              choices: [
                { letter: "A", text: "Protein  synthesis" },
                { letter: "B", text: "ATP production" },
              ],
              answer: "A",
              correct_choice_text: "  atp production ",
            },
          ],
        },
      });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0].answer).toBe("B");
    });

    it("keeps the letter when the correct choice text matches no option", async () => {
      mockBinaryMcq({ answer: "C", correct_choice_text: "ten" });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0].answer).toBe("C");
    });

    it("resolves an answer written as option text to that option's letter", async () => {
      mockBinaryMcq({ answer: "1010" });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0].answer).toBe("A");
    });

    it("leaves the answer unset instead of reading the first character of unmatched text", async () => {
      mockBinaryMcq({ answer: "Binary ten" });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0].answer).toBeNull();
    });

    it("does not pass the correct choice text through to the normalized question", async () => {
      mockBinaryMcq({ answer: "A", correct_choice_text: "1010" });
      const out = await eduaiService.generateQuestions(baseParams);
      expect(out[0]).not.toHaveProperty("correct_choice_text");
    });

    it("asks for the choices before the answer, and for the correct choice's text", async () => {
      mockBinaryMcq({ answer: "A" });
      await eduaiService.generateQuestions(baseParams);
      const { systemPrompt } = axios.post.mock.calls[0][1];
      const schema = systemPrompt.slice(
        systemPrompt.indexOf("Format each question"),
        systemPrompt.indexOf("IMPORTANT FOR MCQ"),
      );
      expect(schema.indexOf('"choices"')).toBeGreaterThan(-1);
      expect(schema.indexOf('"choices"')).toBeLessThan(schema.indexOf('"answer"'));
      expect(schema).toContain('"correct_choice_text"');
    });
  });

  it("parses MCQ choices embedded in the content body", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "What color?\nA) Red\nB) Blue",
            type: "MCQ",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "A",
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].content).toBe("What color?");
    expect(out[0].choices).toEqual([
      { letter: "A", text: "Red" },
      { letter: "B", text: "Blue" },
    ]);
  });

  it("falls back to placeholder choices for an MCQ with none (unenforced count)", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "No choices here",
            type: "MCQ",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "A",
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].choices).toHaveLength(4);
  });

  it("leaves choices empty for an MCQ with none when an exact count is enforced", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "No choices",
            type: "MCQ",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "A",
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions({ ...baseParams, mcqRequiredChoiceCount: 4 });
    expect(out[0].choices).toEqual([]);
  });

  it("dedupes secondary topic ids and drops the primary from them", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "Q?",
            type: "SA",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "a",
            primary_topic_id: 5,
            secondary_topic_ids: [5, 6, 6, 7],
          },
        ],
      },
    });
    const out = await eduaiService.generateQuestions(baseParams);
    expect(out[0].primary_topic_id).toBe(5);
    expect(out[0].secondary_topic_ids).toEqual([6, 7]);
  });

  it("honors system/user prompt overrides via Core systemPrompt field", async () => {
    axios.post.mockResolvedValue({
      status: 200,
      data: {
        content: [
          {
            content: "Q?",
            type: "SA",
            difficulty: "easy",
            reasoning_level: "factual",
            answer: "a",
          },
        ],
      },
    });
    await eduaiService.generateQuestions({
      ...baseParams,
      systemPromptOverride: "sys",
      userPromptOverride: "usr",
    });
    const payload = axios.post.mock.calls[0][1];
    expect(payload.systemPrompt).toBe("sys");
    expect(payload.systemPrompt).not.toContain("READABLE QUESTION AND ANSWER TEXT");
    expect(payload.messages).toEqual([{ role: "user", content: "usr" }]);
  });
});

describe("listCourses", () => {
  it.each([
    ["courses", () => eduaiService.listCourses({ cookie: "session=canary" })],
    ["topics", () => eduaiService.getCourseTopics(42)],
    ["models", () => eduaiService.listAIModels()],
  ])("does not log the raw Axios request for %s failures", async (_name, invoke) => {
    const requestCanary = "AUDIT_CATALOG_REQUEST_CANARY_384b37";
    const cookieCanary = "AUDIT_CATALOG_COOKIE_CANARY_a4c861";
    axios.get.mockRejectedValue(
      Object.assign(new Error(`network ${requestCanary}`), {
        code: "ECONNRESET",
        request: {
          rawHeaders: ["cookie", cookieCanary],
          body: { prompt: requestCanary },
        },
        config: {
          headers: { authorization: `Bearer ${requestCanary}` },
        },
      }),
    );

    await invoke().catch(() => {});

    expect(capturedConsoleOutput()).not.toContain(requestCanary);
    expect(capturedConsoleOutput()).not.toContain(cookieCanary);
  });

  it("throws when not configured", async () => {
    // listCourses is cookie-scoped and does not use the service apiKey; "not
    // configured" means no base URL (isConfigured checks baseURL).
    eduaiService.baseURL = "";
    await expect(eduaiService.listCourses({ cookie: "session=x" })).rejects.toThrow(
      /not configured/i,
    );
  });

  it("tags the no-cookie error with statusCode 401 so the route answers 401 not 500", async () => {
    await expect(eduaiService.listCourses()).rejects.toMatchObject({ statusCode: 401 });
  });

  // #1041: Core answers `{ data, total, page, pageSize }` and the service
  // unwraps it to a plain course array.
  const coursePage = (courses) => ({
    data: { data: courses, total: courses.length, page: 1, pageSize: 200 },
  });

  it("returns the courses unchanged when no codes are ignored", async () => {
    axios.get.mockResolvedValue(coursePage([{ id: 1, code: "CS 101" }]));
    const out = await eduaiService.listCourses({ cookie: "session=x" });
    expect(out).toEqual([{ id: 1, code: "CS 101" }]);
  });

  it("requests a bounded page rather than the whole catalog", async () => {
    axios.get.mockResolvedValue(coursePage([]));
    await eduaiService.listCourses({ cookie: "session=x" });
    expect(axios.get.mock.calls[0][0]).toMatch(/\/api\/courses\?page=1&pageSize=200$/);
  });

  it("filters ignored codes out of the page", async () => {
    config.eduaiIgnoredCourseCodes = ["CS101"];
    axios.get.mockResolvedValue(
      coursePage([
        { id: 1, code: "CS 101" },
        { id: 2, code: "BIO 200" },
      ]),
    );
    const out = await eduaiService.listCourses({ cookie: "session=x" });
    expect(out).toEqual([{ id: 2, code: "BIO 200" }]);
  });

  it("translates a server error response without relaying its body", async () => {
    axios.get.mockRejectedValue(responseError({ status: 404, data: { message: "nope" } }));
    await expect(eduaiService.listCourses({ cookie: "session=x" })).rejects.toThrow(
      /^EduAI API error \(404\)$/,
    );
  });

  it("preserves an upstream 401/403 as statusCode so the route answers it, not 500", async () => {
    // #1569 review follow-up: an expired/invalid caller cookie makes Core answer
    // 401/403 through the Axios-response path. The wrapped service error must
    // carry `.statusCode` so the route returns Core's status instead of 500.
    axios.get.mockRejectedValue(responseError({ status: 401, data: {} }));
    await expect(eduaiService.listCourses({ cookie: "expired" })).rejects.toMatchObject({
      statusCode: 401,
    });

    axios.get.mockRejectedValue(responseError({ status: 403, data: {} }));
    await expect(eduaiService.listCourses({ cookie: "expired" })).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("reports a no-response failure", async () => {
    axios.get.mockRejectedValue(requestError({ code: "ETIMEDOUT" }));
    await expect(eduaiService.listCourses({ cookie: "session=x" })).rejects.toThrow(/timed out/i);
  });

  it("wraps a setup error", async () => {
    axios.get.mockRejectedValue(new Error("weird"));
    await expect(eduaiService.listCourses({ cookie: "session=x" })).rejects.toThrow(
      /^EduAI API error$/,
    );
  });
});

describe("getCourseTopics", () => {
  it("throws when not configured", async () => {
    eduaiService.apiKey = "";
    await expect(eduaiService.getCourseTopics(1)).rejects.toThrow(/not configured/i);
  });

  it("throws when courseId is missing", async () => {
    await expect(eduaiService.getCourseTopics()).rejects.toThrow(/courseId is required/);
  });

  it("returns topic data on success", async () => {
    axios.get.mockResolvedValue({ data: [{ id: 9, name: "Topic" }] });
    const out = await eduaiService.getCourseTopics(42);
    expect(out).toEqual([{ id: 9, name: "Topic" }]);
    expect(axios.get.mock.calls[0][0]).toBe("http://eduai.test/api/courses/42/topics");
  });

  it("translates a server error response", async () => {
    axios.get.mockRejectedValue(responseError({ status: 500, statusText: "ISE", data: {} }));
    await expect(eduaiService.getCourseTopics(42)).rejects.toThrow(/EduAI API error \(500\)/);
  });

  it("reports a no-response failure", async () => {
    axios.get.mockRejectedValue(requestError({ code: "ECONNRESET" }));
    await expect(eduaiService.getCourseTopics(42)).rejects.toThrow(/connection was reset/i);
  });
});

describe("listAIModels", () => {
  it("throws when not configured", async () => {
    eduaiService.apiKey = "";
    await expect(eduaiService.listAIModels()).rejects.toThrow(/not configured/i);
  });

  it("returns the model page data on success", async () => {
    // #1041: `/api/ai-models` answers with the paginated envelope.
    axios.get.mockResolvedValue({
      data: { data: ["a", "b"], total: 2, page: 1, pageSize: 200 },
    });
    const out = await eduaiService.listAIModels();
    expect(out).toEqual(["a", "b"]);
  });

  it("asks Core for usable models only, so cloud models drop out while cloud is off (#2275)", async () => {
    axios.get.mockResolvedValue({ data: { data: [] } });
    await eduaiService.listAIModels({ cookie: "session=abc" });
    expect(new URL(axios.get.mock.calls[0][0]).searchParams.get("usable")).toBe("1");
  });

  it("translates a server error response without relaying its body", async () => {
    axios.get.mockRejectedValue(responseError({ status: 503, data: { error: "busy" } }));
    await expect(eduaiService.listAIModels()).rejects.toThrow(/^EduAI API error \(503\)$/);
  });

  it("wraps a setup error", async () => {
    axios.get.mockRejectedValue(new Error("odd"));
    await expect(eduaiService.listAIModels()).rejects.toThrow(/^EduAI API error$/);
  });
});

describe("testApiKey", () => {
  it("returns failure when neither cookie nor service key is available", async () => {
    eduaiService.apiKey = "";
    const out = await eduaiService.testApiKey();
    expect(out).toEqual({
      success: false,
      error: "Sign in via Core to use AI (session cookie required)",
    });
  });

  it("returns success when the chat call works via service key", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "pong" } });
    const out = await eduaiService.testApiKey();
    expect(out.success).toBe(true);
    expect(out.message).toMatch(/Service key can reach AI/i);
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe("Bearer test-key-123456");
    // No hardcoded seed course — service-key probes are course-free by default.
    expect(axios.post.mock.calls[0][1].courseCode).toBeUndefined();
    expect(axios.post.mock.calls[0][1].courseId).toBeUndefined();
  });

  it("never sends courseId/courseCode even when legacy probe-course config is set (#1109)", async () => {
    config.eduaiProbeCourseId = "cuid-legacy";
    config.eduaiProbeCourseCode = "COSC 121";
    axios.post.mockResolvedValue({ status: 200, data: { content: "pong" } });
    const out = await eduaiService.testApiKey({
      cookie: "__Secure-better-auth.session_token=abc",
    });
    expect(out.success).toBe(true);
    expect(axios.post.mock.calls[0][1].courseId).toBeUndefined();
    expect(axios.post.mock.calls[0][1].courseCode).toBeUndefined();
  });

  it("sends both the service key and the session cookie when both are present", async () => {
    // The probe uses the service key as its primary credential (the success
    // message still names it), but the cookie rides along too — Core needs it
    // to resolve the caller's identity for a Core-owned provider key (#1684
    // review follow-up).
    axios.post.mockResolvedValue({ status: 200, data: { content: "pong" } });
    const out = await eduaiService.testApiKey({
      cookie: "__Secure-better-auth.session_token=abc",
    });
    expect(out.success).toBe(true);
    expect(out.message).toMatch(/Service key can reach AI/i);
    expect(axios.post.mock.calls[0][2].headers.Authorization).toBe("Bearer test-key-123456");
    expect(axios.post.mock.calls[0][2].headers.cookie).toBe(
      "__Secure-better-auth.session_token=abc",
    );
  });

  it("flags auth failure on a 401", async () => {
    axios.post.mockRejectedValue(
      responseError({ status: 401, statusText: "Unauthorized", data: {} }),
    );
    const out = await eduaiService.testApiKey();
    expect(out).toEqual({
      success: false,
      error: "AI authentication failed — sign in via Core again",
    });
  });

  it("flags forbidden access on a 403", async () => {
    axios.post.mockRejectedValue(responseError({ status: 403, statusText: "Forbidden", data: {} }));
    const out = await eduaiService.testApiKey();
    expect(out).toEqual({ success: false, error: "AI access forbidden for this session" });
  });

  it("treats a provider-key failure as a valid EduAI key", async () => {
    axios.post.mockRejectedValue(
      responseError({ status: 400, data: { error: "Invalid API key for provider" } }),
    );
    const out = await eduaiService.testApiKey();
    expect(out.success).toBe(true);
    expect(out.note).toMatch(/provider API keys/i);
  });

  it("returns a generic failure for other errors", async () => {
    axios.post.mockRejectedValue(responseError({ status: 500, statusText: "ISE", data: {} }));
    const out = await eduaiService.testApiKey();
    expect(out.success).toBe(false);
    expect(out.error).toMatch(/API key test failed/);
  });

  it("probes the UBC-hosted model even when client cloud keys are supplied (#2275)", async () => {
    axios.post.mockResolvedValue({ status: 200, data: { content: "pong" } });
    for (const provider of ["google", "openai", "deepseek", "anthropic", "opencode"]) {
      const out = await eduaiService.testApiKey({
        apiKeys: { [provider]: { apiKey: "sk-test", isEnabled: true } },
      });
      expect(out.success).toBe(true);
      expect(out.provider).toBe("vllm");
      const [, body] = axios.post.mock.calls.at(-1);
      expect(body.model).toBe("vllm:qwen3.5-2b-instruct");
      expect(body.apiKeys[provider]).toBeUndefined();
    }
  });
});

describe("getConnectivityTestParams", () => {
  const savedConfigKey = config.googleGenerativeAiApiKey;
  afterEach(() => {
    config.googleGenerativeAiApiKey = savedConfigKey;
  });

  it("uses the UBC-hosted fallback probe model and never the server Google key", () => {
    config.googleGenerativeAiApiKey = "server-google";
    const params = eduaiService.getConnectivityTestParams();
    expect(params).toEqual({
      provider: "vllm",
      model: "vllm:qwen3.5-2b-instruct",
      apiKeys: { vllm: { isEnabled: true } },
    });
  });

  it("uses the smallest campus model from the live catalog", () => {
    const catalog = [
      { provider: "vllm", modelId: "qwen3.5-9b-instruct", name: "9B", isActive: true },
      { provider: "vllm", modelId: "qwen3.5-2b-instruct", name: "2B", isActive: true },
      { provider: "google", modelId: "gemini-2.5-flash", name: "Gemini", isActive: true },
    ];
    const params = eduaiService.getConnectivityTestParams(catalog);
    expect(params.provider).toBe("vllm");
    expect(params.model).toBe("vllm:qwen3.5-2b-instruct");
    expect(params.apiKeys.google).toBeUndefined();
  });

  it("accepts a provider object in the catalog", () => {
    const catalog = [
      { provider: { name: "vllm" }, modelId: "custom-campus-3b", name: "3B", isActive: true },
    ];
    expect(eduaiService.getConnectivityTestParams(catalog).model).toBe("vllm:custom-campus-3b");
  });
});

describe("testApiKey forceProvider", () => {
  const savedConfigKey = config.googleGenerativeAiApiKey;
  afterEach(() => {
    config.googleGenerativeAiApiKey = savedConfigKey;
  });

  it("probes the UBC path (vllm) when forced, ignoring the server Google key", async () => {
    config.googleGenerativeAiApiKey = "server-google";
    axios.get.mockResolvedValue({
      status: 200,
      data: [
        { provider: "vllm", modelId: "qwen3.5-9b-instruct", name: "9B", isActive: true },
        { provider: "vllm", modelId: "qwen3.5-2b-instruct", name: "2B", isActive: true },
      ],
    });
    axios.post.mockResolvedValue({ status: 200, data: { content: "pong" } });
    const out = await eduaiService.testApiKey({ apiKeys: {}, forceProvider: "vllm" });
    expect(out.success).toBe(true);
    expect(out.provider).toBe("vllm");
    const [, body, opts] = axios.post.mock.calls.at(-1);
    expect(body.model).toBe("vllm:qwen3.5-2b-instruct");
    expect(body.apiKeys.vllm.isEnabled).toBe(true);
    expect(body.apiKeys.google).toBeUndefined();
    expect(opts.timeout).toBe(20000);
  });
});
