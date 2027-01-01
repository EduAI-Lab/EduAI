const str = { type: "string" };
const bool = { type: "boolean" };
const object = (properties, required) => ({ type: "object", properties, required });
const content = (op, status, schema) => {
  op.responses[status] ??= {
    description: status === "429" ? "Rate limited" : "Successful response",
  };
  op.responses[status].content = { "application/json": { schema } };
};

/** Apply account contracts reflecting the session, API key and service guards. */
export function applyAccountContracts(paths, schemas) {
  // TA is an enrollment role and is never a Core platform profile role.
  schemas.Profile.properties.role.enum = ["STUDENT", "INSTRUCTOR", "UNIT_ADMIN", "ADMIN"];
  const models = paths["/api/models"].get;
  models.security = [{ session: [] }, { apiKey: [] }, { service: [] }];
  const model = object(
    {
      id: str,
      provider: str,
      name: str,
      supportsTools: bool,
      supportsImages: bool,
      maxTokens: { type: ["integer", "null"] },
      requiresApiKey: bool,
    },
    ["id", "provider", "name", "supportsTools", "supportsImages", "maxTokens", "requiresApiKey"],
  );
  content(models, "200", object({ models: { type: "array", items: model } }, ["models"]));
  content(
    models,
    "429",
    object({ error: { const: "RATE_LIMITED" }, retryAfter: { type: "integer", minimum: 1 } }, [
      "error",
      "retryAfter",
    ]),
  );
  models.responses["429"].headers = {
    "Retry-After": {
      description: "Seconds until the rate limit permits another request.",
      schema: { type: "integer", minimum: 1 },
    },
  };
  const reports = paths["/api/bug-reports"];
  reports.get.security = [{ session: [] }];
  reports.get.description =
    "Read the signed-in user's reports. The mine=true query parameter is required.";
  const mine = reports.get.parameters?.find((p) => p.in === "query" && p.name === "mine");
  if (mine) Object.assign(mine, { required: true, schema: { type: "string", const: "true" } });
  else
    (reports.get.parameters ??= []).push({
      name: "mine",
      in: "query",
      required: true,
      schema: { type: "string", const: "true" },
    });
  const report = object(
    {
      id: str,
      source: { enum: ["CORE", "AI_TUTOR", "QUESTION_MAKER"] },
      status: { enum: ["UNHANDLED", "IN_PROGRESS", "RESOLVED"] },
      description: str,
      bugType: { type: ["string", "null"] },
      isAnonymous: bool,
      pageUrl: { type: ["string", "null"] },
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
    ["id", "source", "status", "description", "isAnonymous", "createdAt", "updatedAt"],
  );
  content(reports.get, "200", object({ reports: { type: "array", items: report } }, ["reports"]));
  reports.post.security = [{ session: [] }, { service: [] }];
  reports.post.description =
    "Browser reports use the session identity. AI_TUTOR and QUESTION_MAKER reports require the service bearer key.";
  delete reports.post.responses["200"];
  content(reports.post, "201", object({ id: str }, ["id"]));
}
