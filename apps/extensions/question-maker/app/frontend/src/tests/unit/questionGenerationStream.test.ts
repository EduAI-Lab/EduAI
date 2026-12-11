import { beforeEach, describe, expect, it, vi } from "vitest";
const { post, invalidate } = vi.hoisted(() => ({ post: vi.fn(), invalidate: vi.fn() }));
vi.mock("../../services/api", () => ({
  default: { post },
  invalidateProviderKeyOnAuthFailure: invalidate,
}));
import { streamQuestionGeneration } from "../../services/questionGenerationStream";
const request = { prompt: "loops", courseId: 7, questionType: "MCQ" as const, numQuestions: 10 };
const question = { content: "First question", type: "MCQ" };
type TestStreamEvent = { type: string };
const line = <T extends TestStreamEvent>(event: T) => JSON.stringify(event) + "\n";
const complete = (questions: unknown[], extra = {}) => ({
  type: "complete",
  success: true,
  data: { questions, count: questions.length, course: { id: 7 } },
  ...extra,
});
beforeEach(() => vi.clearAllMocks());
describe("progressive generation transport", () => {
  it("accepts an already-parsed JSON response from a backend that does not stream", async () => {
    const payload = complete([question]);
    post.mockImplementation(async (_url, _body, options) => {
      const json = JSON.stringify(payload, null, 2);
      options.onDownloadProgress({
        event: {
          target: {
            responseText: json,
            getResponseHeader: () => "application/json; charset=utf-8",
          },
        },
      });
      return { data: options.transformResponse[0](json, { "content-type": "application/json" }) };
    });
    const onQuestion = vi.fn();
    const result = await streamQuestionGeneration(request, { onQuestion });
    expect(result.data.questions).toEqual([question]);
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith(question, 1);
  });
  it("reports a JSON generation failure without calling the text parser", async () => {
    post.mockResolvedValue({
      data: { success: false, error: "Provider unavailable", data: { questions: [] } },
    });
    await expect(streamQuestionGeneration(request, { onQuestion: vi.fn() })).rejects.toThrow(
      "Provider unavailable",
    );
  });
  it("rejects an unexpected response object with a useful error", async () => {
    post.mockResolvedValue({ data: { unexpected: true } });
    await expect(streamQuestionGeneration(request, { onQuestion: vi.fn() })).rejects.toThrow(
      "Invalid question generation response",
    );
  });
  it("delivers a question before the HTTP response completes", async () => {
    let finish: (value: { data: string }) => void = () => {};
    let options: any;
    post.mockImplementation((_url, _body, config) => {
      options = config;
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const onQuestion = vi.fn();
    const pending = streamQuestionGeneration(request, { onQuestion });
    const first =
      line({ type: "started", requested: 10 }) + line({ type: "question", question, count: 1 });
    options.onDownloadProgress({ event: { target: { responseText: first } } });
    expect(onQuestion).toHaveBeenCalledWith(question, 1);
    expect(post.mock.calls[0][1]).toMatchObject({ streaming: true, numQuestions: 10 });
    finish({ data: first + line(complete([question])) });
    expect((await pending).data.questions).toHaveLength(1);
    expect(onQuestion).toHaveBeenCalledTimes(1);
  });
  it("delivers all ten drafts in order without replaying the final response", async () => {
    const questions = Array.from({ length: request.numQuestions }, (_, index) => ({
      ...question,
      content: `Question ${index + 1}`,
    }));
    const onQuestion = vi.fn();
    post.mockImplementation(async (_url, _body, options) => {
      let snapshot = "";
      for (const [index, draft] of questions.entries()) {
        snapshot += line({ type: "question", question: draft, count: index + 1 });
        options.onDownloadProgress({ event: { target: { responseText: snapshot } } });
        expect(onQuestion).toHaveBeenCalledTimes(index + 1);
        expect(onQuestion).toHaveBeenLastCalledWith(draft, index + 1);
      }
      return { data: snapshot + JSON.stringify(complete(questions)) };
    });

    const result = await streamQuestionGeneration(request, { onQuestion });
    expect(result.data).toMatchObject({ questions, count: 10 });
    expect(onQuestion).toHaveBeenCalledTimes(10);
  });

  it("rejects a skipped sequence number while retaining the draft already delivered", async () => {
    const onQuestion = vi.fn();
    const first = line({ type: "question", question, count: 1 });
    const skipped = line({
      type: "question",
      question: { ...question, content: "Third" },
      count: 3,
    });
    post.mockImplementation(async (_url, _body, options) => {
      options.onDownloadProgress({ event: { target: { responseText: first + skipped } } });
      return { data: first + skipped + line(complete([question])) };
    });

    await expect(streamQuestionGeneration(request, { onQuestion })).rejects.toThrow(
      "Invalid question generation stream",
    );
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith(question, 1);
  });

  it("buffers fragmented JSON and ignores repeated progress snapshots and heartbeats", async () => {
    const onQuestion = vi.fn();
    const payload =
      line({ type: "question", question: { ...question, content: "Python 中文" }, count: 1 }) +
      line({ type: "heartbeat" }) +
      line(complete([question]));
    post.mockImplementation(async (_url, _body, options) => {
      for (const text of [
        payload.slice(0, 12),
        payload.slice(0, 12),
        payload.slice(0, 30),
        payload,
      ])
        options.onDownloadProgress({ event: { target: { responseText: text } } });
      return { data: payload };
    });
    await streamQuestionGeneration(request, { onQuestion });
    expect(onQuestion).toHaveBeenCalledTimes(1);
    expect(onQuestion.mock.calls[0][0].content).toContain("中文");
  });
  it("re-reads an incomplete record when an XHR snapshot ends inside a Unicode character", async () => {
    const onQuestion = vi.fn();
    const event = line({
      type: "question",
      question: { ...question, content: "Python 中文" },
      count: 1,
    });
    post.mockImplementation(async (_url, _body, options) => {
      const partial = event.slice(0, event.indexOf("中")) + "\uFFFD";
      options.onDownloadProgress({ event: { target: { responseText: partial } } });
      expect(onQuestion).not.toHaveBeenCalled();
      options.onDownloadProgress({ event: { target: { responseText: event } } });
      return { data: event + line(complete([question])) };
    });
    await streamQuestionGeneration(request, { onQuestion });
    expect(onQuestion.mock.calls[0][0].content).toBe("Python 中文");
  });

  it("returns partial completion metadata without discarding streamed questions", async () => {
    post.mockResolvedValue({
      data:
        line({ type: "question", question, count: 1 }) +
        line(
          complete([question], {
            error: "Generated 1 of 10",
            data: { questions: [question], count: 1, incomplete: true, requested: 10 },
          }),
        ),
    });
    const onQuestion = vi.fn();
    const result = await streamQuestionGeneration(request, { onQuestion });
    expect(result.data.incomplete).toBe(true);
    expect(result.error).toBe("Generated 1 of 10");
    expect(onQuestion).toHaveBeenCalledTimes(1);
  });
  it("keeps emitted drafts observable when the connection subsequently fails", async () => {
    const onQuestion = vi.fn();
    post.mockImplementation(async (_url, _body, options) => {
      options.onDownloadProgress({
        event: { target: { responseText: line({ type: "question", question, count: 1 }) } },
      });
      throw new Error("Disconnected");
    });
    await expect(streamQuestionGeneration(request, { onQuestion })).rejects.toThrow("Disconnected");
    expect(onQuestion).toHaveBeenCalledWith(question, 1);
  });
  it("preserves provider-key invalidation for an error reported after streaming starts", async () => {
    post.mockResolvedValue({
      data: line({
        type: "complete",
        success: false,
        error: "Key rejected",
        code: "PROVIDER_API_KEY_REQUIRED",
        data: { questions: [], count: 0 },
      }),
    });
    await expect(streamQuestionGeneration(request, { onQuestion: vi.fn() })).rejects.toThrow(
      "Key rejected",
    );
    expect(invalidate).toHaveBeenCalledOnce();
  });
  it("keeps drafts while invalidating a provider key rejected after partial success", async () => {
    const onQuestion = vi.fn();
    post.mockResolvedValue({
      data:
        line({ type: "question", question, count: 1 }) +
        line(
          complete([question], {
            code: "PROVIDER_API_KEY_REQUIRED",
            error: "Key rejected",
            data: { questions: [question], count: 1, requested: 10, incomplete: true },
          }),
        ),
    });
    const result = await streamQuestionGeneration(request, { onQuestion });
    expect(result.data.questions).toEqual([question]);
    expect(result.data.incomplete).toBe(true);
    expect(onQuestion).toHaveBeenCalledExactlyOnceWith(question, 1);
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ response: expect.objectContaining({ status: 400 }) }),
      false,
    );
  });

  it("keeps JSON error responses available to the shared auth interceptor", async () => {
    post.mockImplementation(async (_url, _body, options) => {
      const transform = options.transformResponse[0];
      expect(
        transform('{"error":"Authentication required"}', { "content-type": "application/json" }),
      ).toEqual({ error: "Authentication required" });
      const payload = line(complete([]));
      expect(transform(payload, { "content-type": "application/x-ndjson" })).toBe(payload);
      return { data: payload };
    });
    await streamQuestionGeneration(request, { onQuestion: vi.fn() });
  });

  it("rejects an incomplete stream and passes the caller cancellation signal", async () => {
    const controller = new AbortController();
    post.mockResolvedValue({ data: line({ type: "started", requested: 10 }) });
    await expect(
      streamQuestionGeneration(request, { onQuestion: vi.fn(), signal: controller.signal }),
    ).rejects.toThrow("before completion");
    expect(post.mock.calls[0][2].signal).toBe(controller.signal);
  });
});
