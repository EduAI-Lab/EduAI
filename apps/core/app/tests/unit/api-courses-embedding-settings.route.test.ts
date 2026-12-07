// @vitest-environment node
// #1213 — GET/PATCH /api/courses/:courseId/embedding-settings: auth gate,
// manage-access gate, validation, the settings-changed audit guard, and the
// optional reEmbed-after-save branch.
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/ai/cloud-providers.server", async () =>
  (await import("../helpers/cloud-providers")).cloudProvidersModule(),
);
vi.mock("~/lib/auth/server", () => ({
  auth: { api: { getSession: vi.fn() } },
}));

vi.mock("~/lib/courses/access.server", () => ({
  getCourseIfCanManageMaterials: vi.fn(),
}));

vi.mock("~/lib/prisma.server", () => ({
  default: { course: { update: vi.fn() } },
}));

vi.mock("~/lib/ai/embedding", () => ({
  ALLOWED_CLOUD_EMBEDDING_MODELS: ["cloud-model"],
  ALLOWED_LOCAL_EMBEDDING_MODELS: ["local-model"],
  clearCourseEmbeddingSettingsCache: vi.fn(),
  isEmbeddingIndexStale: vi.fn().mockReturnValue(false),
  parseEmbeddingSettingsUpdate: vi.fn(),
  resolveEffectiveEmbeddingSettings: vi
    .fn()
    .mockReturnValue({ provider: "openai", model: "text-embedding-3" }),
  validateEmbeddingSettingsUpdate: vi.fn(),
}));

vi.mock("~/lib/ai/re-embed-job.server", () => ({
  startOrResumeReEmbedJob: vi.fn(),
  serializeReEmbedJob: vi.fn(<T>(job: T) => job),
}));

vi.mock("~/lib/logging.server", () => ({
  fireAndForget: vi.fn((p: Promise<unknown>) => p),
  logAuditAction: vi.fn().mockResolvedValue(undefined),
  logSystemError: vi.fn().mockResolvedValue(undefined),
}));

import { loader, action } from "~/routes/api/courses.embedding-settings.$";
import { auth } from "~/lib/auth/server";
import { getCourseIfCanManageMaterials } from "~/lib/courses/access.server";
import prisma from "~/lib/prisma.server";
import { parseEmbeddingSettingsUpdate, validateEmbeddingSettingsUpdate } from "~/lib/ai/embedding";
import { startOrResumeReEmbedJob } from "~/lib/ai/re-embed-job.server";
import { logAuditAction } from "~/lib/logging.server";
import { QueueUnavailableError } from "~/lib/queue/errors.server";
import type { RouteRequestBody } from "../helpers/route-fixtures";
import { cloudProvidersState } from "../helpers/cloud-providers";

const BASE_COURSE = {
  id: "course-1",
  embeddingProvider: "openai",
  embeddingModel: "text-embedding-3",
  embeddedWithProvider: "openai",
  embeddedWithModel: "text-embedding-3",
  lastEmbeddedAt: null,
};

function makeLoaderArgs(courseId?: string) {
  return {
    request: new Request("http://localhost/api/courses/course-1/embedding-settings"),
    params: courseId === undefined ? { courseId: "course-1" } : { courseId },
    context: {} as never,
  } as never;
}

function makeActionArgs(body: RouteRequestBody, method = "PATCH") {
  // A bodyless method carries no body at all, so the key is added only when the
  // caller passed one.
  const init: RequestInit = { method, headers: { "Content-Type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return {
    request: new Request("http://localhost/api/courses/course-1/embedding-settings", init),
    params: { courseId: "course-1" },
    context: {} as never,
  } as never;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth.api.getSession).mockResolvedValue({
    user: { id: "u1", role: "INSTRUCTOR" },
  } as never);
  vi.mocked(getCourseIfCanManageMaterials).mockResolvedValue(BASE_COURSE as never);
});

describe("GET /api/courses/:courseId/embedding-settings", () => {
  it("returns 401 for anonymous callers", async () => {
    vi.mocked(auth.api.getSession).mockResolvedValue(null as never);
    const res = await loader(makeLoaderArgs());
    expect(res.status).toBe(401);
  });

  it("returns 400 when courseId is missing", async () => {
    const res = await loader(makeLoaderArgs(""));
    expect(res.status).toBe(400);
  });

  it("returns 404 when the caller cannot manage the course", async () => {
    vi.mocked(getCourseIfCanManageMaterials).mockResolvedValue(null);
    const res = await loader(makeLoaderArgs());
    expect(res.status).toBe(404);
  });

  it("returns settings + effective + allow-lists on success", async () => {
    const res = await loader(makeLoaderArgs());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.settings.embeddingProvider).toBe("openai");
    expect(body.allowedLocalModels).toEqual(["local-model"]);
    expect(body.allowedCloudModels).toEqual(["cloud-model"]);
    expect(body.cloudAllowed).toBe(true);
  });

  it("hides cloud models and resolves under the policy while cloud providers are off", async () => {
    cloudProvidersState.enabled = false;
    try {
      const res = await loader(makeLoaderArgs());
      const body = await res.json();
      expect(body.cloudAllowed).toBe(false);
      expect(body.allowedCloudModels).toEqual([]);
      const { resolveEffectiveEmbeddingSettings } = await import("~/lib/ai/embedding");
      expect(resolveEffectiveEmbeddingSettings).toHaveBeenCalledWith(expect.anything(), false);
    } finally {
      cloudProvidersState.enabled = true;
    }
  });
});

describe("PATCH /api/courses/:courseId/embedding-settings", () => {
  it("rejects non-PATCH methods with 405", async () => {
    const res = await action(makeActionArgs({}, "DELETE"));
    expect(res.status).toBe(405);
  });

  it("returns 400 for invalid JSON", async () => {
    const args = {
      request: new Request("http://localhost/api/courses/course-1/embedding-settings", {
        method: "PATCH",
        body: "not json",
      }),
      params: { courseId: "course-1" },
      context: {} as never,
    } as never;
    const res = await action(args);
    expect(res.status).toBe(400);
  });

  it("returns 400 when parseEmbeddingSettingsUpdate rejects the body", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: false,
      error: "BAD_SHAPE",
    } as never);
    const res = await action(makeActionArgs({ embeddingProvider: 123 }));
    expect(res.status).toBe(400);
  });

  it("returns 400 when validateEmbeddingSettingsUpdate rejects the transition", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "openai", embeddingModel: "text-embedding-3" },
    } as never);
    vi.mocked(validateEmbeddingSettingsUpdate).mockReturnValue({
      ok: false,
      error: "UNSUPPORTED_MODEL",
    } as never);
    const res = await action(
      makeActionArgs({ embeddingProvider: "openai", embeddingModel: "text-embedding-3" }),
    );
    expect(res.status).toBe(400);
  });

  it("updates settings, skips the audit event, and skips re-embed when nothing changed", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "openai", embeddingModel: "text-embedding-3" },
    } as never);
    vi.mocked(validateEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "openai", embeddingModel: "text-embedding-3" },
    } as never);
    vi.mocked(prisma.course.update).mockResolvedValue(BASE_COURSE as never);

    const res = await action(
      makeActionArgs({ embeddingProvider: "openai", embeddingModel: "text-embedding-3" }),
    );
    expect(res.status).toBe(200);
    expect(logAuditAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "EMBEDDING_SETTINGS_CHANGED" }),
    );
    expect(startOrResumeReEmbedJob).not.toHaveBeenCalled();
  });

  it("logs EMBEDDING_SETTINGS_CHANGED and starts a re-embed job when reEmbed:true", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(validateEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(prisma.course.update).mockResolvedValue({
      ...BASE_COURSE,
      embeddingProvider: "ollama",
      embeddingModel: "mxbai-embed-large",
    } as never);
    vi.mocked(startOrResumeReEmbedJob).mockResolvedValue({
      job: { id: "job-1" },
      created: true,
    } as never);

    const res = await action(
      makeActionArgs({
        embeddingProvider: "ollama",
        embeddingModel: "mxbai-embed-large",
        reEmbed: true,
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.reEmbedJob).toEqual({ id: "job-1" });
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "EMBEDDING_SETTINGS_CHANGED" }),
    );
    expect(logAuditAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "RE_EMBED_JOB_CREATED" }),
    );
  });

  it("does not log a second creation when reEmbed:true reuses the active job", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(validateEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(prisma.course.update).mockResolvedValue({
      ...BASE_COURSE,
      embeddingProvider: "ollama",
      embeddingModel: "mxbai-embed-large",
    } as never);
    vi.mocked(startOrResumeReEmbedJob).mockResolvedValue({
      job: { id: "job-existing" },
      created: false,
    } as never);

    const res = await action(
      makeActionArgs({
        embeddingProvider: "ollama",
        embeddingModel: "mxbai-embed-large",
        reEmbed: true,
      }),
    );

    expect(res.status).toBe(200);
    expect(logAuditAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ actionCode: "RE_EMBED_JOB_CREATED" }),
    );
  });

  it("maps a re-embed database outage to 503", async () => {
    vi.mocked(parseEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(validateEmbeddingSettingsUpdate).mockReturnValue({
      ok: true,
      value: { embeddingProvider: "ollama", embeddingModel: "mxbai-embed-large" },
    } as never);
    vi.mocked(prisma.course.update).mockResolvedValue({
      ...BASE_COURSE,
      embeddingProvider: "ollama",
      embeddingModel: "mxbai-embed-large",
    } as never);
    vi.mocked(startOrResumeReEmbedJob).mockRejectedValueOnce(
      new QueueUnavailableError("Database unavailable"),
    );

    const res = await action(
      makeActionArgs({
        embeddingProvider: "ollama",
        embeddingModel: "mxbai-embed-large",
        reEmbed: true,
      }),
    );
    expect(res.status).toBe(503);
  });
});
