// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("~/lib/prisma.server", () => ({
  default: {
    courseTopic: { findMany: vi.fn() },
    courseMaterial: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));
vi.mock("~/lib/topics/material-topics.server", () => ({
  MATERIAL_TOPIC_WHERE: { deletedAt: null, reviewStatus: "ACCEPTED" },
}));
import prisma from "~/lib/prisma.server";
import { getTopicMaterialContext } from "~/lib/materials/topic-context.server";

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.courseTopic.findMany).mockResolvedValue([
    { id: "topic-a", name: "Trees" },
  ] as never);
  vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
    { id: "linked-file", title: "Trees.pdf", derivedTopics: [{ topicId: "topic-a" }] },
  ] as never);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([
    { content: "A tree is an acyclic connected graph." },
  ]);
});
describe("topic-scoped course file context", () => {
  it("filters by course and accepted topic links before reading passages", async () => {
    const result = await getTopicMaterialContext("course-a", ["topic-a"], "traversal");
    expect(prisma.courseMaterial.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          courseId: "course-a",
          deletedAt: null,
          status: "READY",
          duplicateOfId: null,
          derivedTopics: {
            some: {
              topicId: { in: ["topic-a"] },
              topic: { deletedAt: null, reviewStatus: "ACCEPTED" },
            },
          },
        },
      }),
    );
    expect(prisma.$queryRaw).toHaveBeenCalledWith(
      expect.any(Array),
      "linked-file",
      "course-a",
      "Trees OR traversal",
    );
    expect(result.sources).toEqual([
      {
        id: "linked-file",
        title: "Trees.pdf",
        topicIds: ["topic-a"],
        text: "A tree is an acyclic connected graph.",
      },
    ]);
  });
  it("rejects deleted, unaccepted or foreign topic ids without reading files", async () => {
    vi.mocked(prisma.courseTopic.findMany).mockResolvedValue([]);
    await expect(getTopicMaterialContext("course-a", ["foreign"], "")).rejects.toMatchObject({
      code: "INVALID_SELECTED_TOPICS",
    });
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
  it("requires usable files for every selected topic", async () => {
    vi.mocked(prisma.courseTopic.findMany).mockResolvedValue([
      { id: "topic-a", name: "Trees" },
      { id: "topic-b", name: "Sorting" },
    ] as never);
    await expect(
      getTopicMaterialContext("course-a", ["topic-a", "topic-b"], ""),
    ).rejects.toMatchObject({ code: "SELECTED_TOPICS_HAVE_NO_USABLE_FILES" });
  });
  it("bounds context and uses raw text only from the same linked file if chunks are missing", async () => {
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ content: "Trees raw text" }]);
    const result = await getTopicMaterialContext("course-a", ["topic-a"], "");
    expect(result.sources[0].text).toBe("Trees raw text");
    expect(prisma.$queryRaw).toHaveBeenLastCalledWith(
      expect.any(Array),
      48000,
      "linked-file",
      "course-a",
    );
    vi.mocked(prisma.$queryRaw).mockResolvedValue([{ content: "x".repeat(100000) }]);
    expect(
      (await getTopicMaterialContext("course-a", ["topic-a"], "")).sources[0].text.length,
    ).toBeLessThanOrEqual(48000);
  });
  it("rejects an oversized set rather than silently dropping selected files", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue(Array(41).fill({}) as never);
    await expect(getTopicMaterialContext("course-a", ["topic-a"], "")).rejects.toMatchObject({
      code: "TOO_MANY_TOPIC_FILES",
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });
});
