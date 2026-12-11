import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("../../src/config/database.js", () => ({ prisma: { topics: { findMany: vi.fn() } } }));
vi.mock("../../src/services/coreApiService.js", () => ({
  getTopicMaterialContextFromCore: vi.fn(),
}));
import { prisma } from "../../src/config/database.js";
import { getTopicMaterialContextFromCore } from "../../src/services/coreApiService.js";
import { questionMaterialContext } from "../../src/services/questionMaterialContext.js";

const args = {
  qmCourseId: 3,
  coreCourseId: "course-a",
  topicIds: ["qm-a", "qm-b"],
  prompt: "graphs",
  cookie: "session=caller",
  signal: new AbortController().signal,
};
beforeEach(() => {
  vi.clearAllMocks();
  prisma.topics.findMany.mockResolvedValue([
    { id: "qm-a", coreTopicId: "core-a" },
    { id: "qm-b", coreTopicId: "core-b" },
  ]);
  getTopicMaterialContextFromCore.mockResolvedValue({
    sources: [{ id: "file-a", topicIds: ["core-a", "core-b"], text: "Graph traversal" }],
  });
});
describe("question generation material context", () => {
  it("maps QM topics to Core and forwards the caller session and deadline signal", async () => {
    const sources = await questionMaterialContext(args);
    expect(prisma.topics.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { courseId: 3, id: { in: ["qm-a", "qm-b"] } } }),
    );
    expect(getTopicMaterialContextFromCore).toHaveBeenCalledWith("course-a", ["core-a", "core-b"], {
      query: "graphs",
      cookie: args.cookie,
      signal: args.signal,
    });
    expect(sources[0].id).toBe("file-a");
  });
  it("rejects topics from another course before retrieving files", async () => {
    prisma.topics.findMany.mockResolvedValue([{ id: "qm-a", coreTopicId: "core-a" }]);
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
    expect(getTopicMaterialContextFromCore).not.toHaveBeenCalled();
  });
  it.each([undefined, null, []])(
    "allows general generation without a topic selection: %j",
    async (topicIds) => {
      expect(await questionMaterialContext({ ...args, topicIds })).toEqual([]);
      expect(prisma.topics.findMany).not.toHaveBeenCalled();
      expect(getTopicMaterialContextFromCore).not.toHaveBeenCalled();
    },
  );
  it.each(["qm-a", {}, [""], [null]])("rejects malformed selections: %j", async (topicIds) => {
    await expect(questionMaterialContext({ ...args, topicIds })).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
    expect(getTopicMaterialContextFromCore).not.toHaveBeenCalled();
  });
  it("rejects unmapped selected topics", async () => {
    prisma.topics.findMany.mockResolvedValue([
      { id: "qm-a", coreTopicId: null },
      { id: "qm-b", coreTopicId: "core-b" },
    ]);
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      code: "TOPICS_NOT_LINKED_TO_CORE",
    });
  });
  it.each([
    [401, "QM_TOPIC_CONTEXT_AUTH_REQUIRED"],
    [403, "QM_TOPIC_CONTEXT_FORBIDDEN"],
  ])("provides an actionable error when Core rejects access with HTTP %s", async (status, code) => {
    getTopicMaterialContextFromCore.mockRejectedValue({ status });
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      status,
      code,
      isMaterialContextError: true,
    });
  });
  it("explains when a selected topic is no longer active in Core", async () => {
    getTopicMaterialContextFromCore.mockRejectedValue({
      code: "INVALID_SELECTED_TOPICS",
      status: 400,
    });
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      code: "QM_SELECTED_TOPICS_UNAVAILABLE",
      status: 400,
    });
  });
  it("never falls back to general generation when files are unavailable", async () => {
    getTopicMaterialContextFromCore.mockRejectedValue({
      code: "SELECTED_TOPICS_HAVE_NO_USABLE_FILES",
      status: 422,
    });
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      status: 422,
      isMaterialContextError: true,
    });
    getTopicMaterialContextFromCore.mockResolvedValue({ sources: [] });
    await expect(questionMaterialContext(args)).rejects.toMatchObject({
      code: "SELECTED_TOPICS_HAVE_NO_USABLE_FILES",
    });
  });
});
