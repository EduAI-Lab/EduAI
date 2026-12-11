import { isString } from "@eduai/ui/primitive-union";
import api, { invalidateProviderKeyOnAuthFailure } from "./api";
import type { AxiosError } from "axios";
import type {
  EduAIQuestionGenerationRequest,
  EduAIQuestionGenerationResponse,
} from "./eduaiService";

export type GeneratedQuestion = EduAIQuestionGenerationResponse["data"]["questions"][number];
export interface GenerationStreamOptions {
  onQuestion: (question: GeneratedQuestion, received: number) => void;
  signal?: AbortSignal;
}

/** Consumes complete NDJSON records while Axios retains cookie/auth handling. */
export async function streamQuestionGeneration(
  request: EduAIQuestionGenerationRequest,
  options: GenerationStreamOptions,
): Promise<EduAIQuestionGenerationResponse> {
  let consumed = 0;
  let completion: EduAIQuestionGenerationResponse | undefined;
  let streamError: Error | undefined;
  let received = 0;
  const body = { ...request, streaming: true };
  const receiveQuestion = (question: GeneratedQuestion, count: number) => {
    if (count <= received) return;
    if (count !== received + 1 || !isString(question?.content))
      throw new Error("Invalid question generation stream.");
    received++;
    options.onQuestion(question, received);
  };
  const consume = (text: string, final = false) => {
    // Only advance past complete records. A partial UTF-8 character at the
    // end of an XHR snapshot can change when more bytes arrive.
    const end = final ? text.length : text.lastIndexOf("\n") + 1;
    if (end <= consumed) return;
    const lines = text.slice(consumed, end).split("\n");
    consumed = end;
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = JSON.parse(line);
      if (event.type === "question") {
        receiveQuestion(event.question, event.count);
      } else if (event.type === "complete") {
        completion = event;
      } else if (event.type === "error") {
        throw new Error(isString(event.error) ? event.error : "Question generation stopped.");
      }
    }
  };
  const response = await api.post("/api/eduai/generate-questions", body, {
    signal: options.signal,
    responseType: "text",
    transformResponse: [
      (data: string, headers) => {
        if (String(headers?.["content-type"]).includes("application/x-ndjson")) return data;
        try {
          return JSON.parse(data);
        } catch {
          return data;
        }
      },
    ],
    headers: { Accept: "application/x-ndjson" },
    onDownloadProgress: (progress) => {
      const target = progress.event?.target as XMLHttpRequest | undefined;
      if (!target || !isString(target.responseText) || streamError) return;
      const contentType = target.getResponseHeader?.("content-type");
      if (contentType && !contentType.includes("application/x-ndjson")) return;
      try {
        consume(target.responseText);
      } catch (error) {
        streamError =
          error instanceof Error ? error : new Error("Invalid question generation stream.");
      }
    },
  });
  if (streamError) throw streamError;
  if (isString(response.data)) {
    consume(response.data, true);
  } else if (
    response.data &&
    (response.data.success === true || response.data.success === false) &&
    Array.isArray(response.data.data?.questions)
  ) {
    // Older backends can answer this endpoint with a normal JSON envelope.
    // Axios has already parsed it; do not pass the object to the text parser.
    completion = response.data;
    response.data.data.questions.forEach((question: GeneratedQuestion, index: number) =>
      receiveQuestion(question, index + 1),
    );
  } else {
    throw new Error("Invalid question generation response.");
  }
  if (!completion)
    throw new Error(
      "Generation ended before completion. Keep any drafts already shown and try again.",
    );
  const result = completion as EduAIQuestionGenerationResponse;
  if (!result.success || result.code === "PROVIDER_API_KEY_REQUIRED") {
    const error = Object.assign(
      new Error(result.error ?? "The model did not produce a usable question."),
      {
        response: { status: result.code === "PROVIDER_API_KEY_REQUIRED" ? 400 : 422, data: result },
        config: { data: body },
      },
    );
    invalidateProviderKeyOnAuthFailure(error as unknown as AxiosError, false);
    if (!result.success) throw error;
  }
  return result;
}
