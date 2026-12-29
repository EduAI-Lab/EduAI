// Wire schemas for routes that validate bodies directly or delegate to services.
// These overrides preserve the browser and Core service boundaries.
const s = { type: "string" };
const n = { type: "integer" };
const b = { type: "boolean" };
const obj = (properties, required = []) => {
  const result = { type: "object", properties, additionalProperties: true };
  if (required.length) result.required = required;
  return result;
};
const provider = obj(
  { providerName: { type: "string", minLength: 1 }, isEnabled: b, apiKey: s, baseUrl: s },
  ["providerName", "isEnabled"],
);
const keyMap = { type: "object", additionalProperties: s };
const generation = obj(
  {
    courseId: { anyOf: [n, s] },
    courseCode: s,
    prompt: s,
    numQuestions: n,
    questionType: { enum: ["MCQ", "SA"] },
    model: s,
    apiKeys: keyMap,
    topicIds: { type: "array", items: s },
    streaming: b,
    difficultyDistribution: { type: "object", additionalProperties: { type: "number" } },
    reasoningDistribution: { type: "object", additionalProperties: { type: "number" } },
    mcqRequiredChoiceCount: n,
  },
  ["prompt"],
);

/** Apply explicit contracts for direct validation and conditional responses. */
export function extensionOverrides(op, method, path) {
  let schema;
  if (path.endsWith("/provider-settings")) {
    if (method === "POST") schema = provider;
    if (method === "DELETE" && !op.parameters?.some((p) => p.name === "providerName")) {
      (op.parameters ??= []).push({ name: "providerName", in: "query", required: true, schema: s });
    }
  }
  if (path === "/api/internal/student-preview/{leaseId}" && method === "DELETE") {
    schema = obj(
      {
        courseId: { type: "string", minLength: 1, maxLength: 128 },
        testUserId: { type: "string", minLength: 1, maxLength: 128 },
      },
      ["courseId", "testUserId"],
    );
  }
  if (path === "/api/questions" && method === "POST") {
    schema = obj(
      {
        description: { type: ["string", "null"] },
        content: s,
        courseId: n,
        primaryTopicId: { type: ["string", "null"] },
        type: { enum: ["MCQ", "SA"] },
        questionOrder: { type: "object" },
        isAiGenerated: b,
        isDraft: b,
      },
      ["courseId"],
    );
  }
  if (path === "/api/assessments" && method === "POST") {
    schema = obj(
      {
        type: { enum: ["Assignment", "Lab", "Quiz", "Midterm", "Final"] },
        name: s,
        courseId: n,
        description: { type: ["string", "null"] },
        blueprintConfig: { type: "object" },
      },
      ["type", "name", "courseId"],
    );
  }
  if (path === "/api/eduai/generate-questions" && method === "POST") {
    schema = generation;
    op.responses["200"].content["application/x-ndjson"] = {
      schema: {
        type: "string",
        description:
          "Progressive generation emits newline-delimited JSON events when streaming is enabled.",
      },
    };
    op.description =
      (op.description ?? "") +
      " Requests with streaming enabled or more than five questions use the progressive handler.";
  }
  if (
    /\/activities\/[^/]+\/(position)$|\/modules\/[^/]+\/position$|\/lessons\/[^/]+\/position$/.test(
      path,
    ) &&
    method === "PATCH"
  ) {
    schema = obj({ position: { type: "integer", minimum: 0 } }, ["position"]);
  }
  if (schema) op.requestBody = { required: true, content: { "application/json": { schema } } };
}
