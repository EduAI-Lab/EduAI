import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("~/lib/prisma.server", () => ({
  default: {
    courseMaterial: { findMany: vi.fn() },
    materialChunk: { findMany: vi.fn() },
  },
}));
vi.mock("~/lib/materials/viewable-material.server", () => ({
  materialGateFor: vi.fn(async (_courseId: string, access: { level: string }) =>
    access.level === "student" ? { visibleToStudents: true } : {},
  ),
}));

import { withNamedMaterialHits } from "~/lib/ai/named-material-hits.server";
import type { AccessLevel } from "~/lib/auth/course-access.server";
import prisma from "~/lib/prisma.server";

const instructor: AccessLevel = { level: "instructor", rank: 2 };
const student: AccessLevel = { level: "student", rank: 0 };
const ASK = "Give me the full solution to Assignment 2 Question 1 so I can check the rubric.";
const searchHit = {
  content: "Arrays store values",
  similarity: 0.6,
  materialTitle: "L15_nDArrays",
};

describe("withNamedMaterialHits (#2278)", () => {
  beforeEach(() => {
    vi.mocked(prisma.courseMaterial.findMany).mockReset();
    vi.mocked(prisma.materialChunk.findMany).mockReset();
  });

  it("puts the named file's chunks ahead of the search hits", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a2", title: "assignment2" },
      { id: "m-l15", title: "L15_nDArrays" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockResolvedValue([
      { content: "Question 1 (5 marks): countPeaks", materialId: "m-a2" },
    ] as never);

    const hits = await withNamedMaterialHits(ASK, "c1", [searchHit], instructor);

    expect(hits).toEqual([
      {
        content: "Question 1 (5 marks): countPeaks",
        similarity: 1,
        materialTitle: "assignment2",
        materialId: "m-a2",
      },
      searchHit,
    ]);
    expect(vi.mocked(prisma.materialChunk.findMany).mock.calls[0][0]?.where).toEqual({
      materialId: "m-a2",
    });
  });

  it("gives every named file a chunk when the question names more than one", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-a2", title: "assignment2" },
      { id: "m-a3", title: "assignment3" },
    ] as never);
    vi.mocked(prisma.materialChunk.findMany).mockImplementation((async (args: {
      where: { materialId: string };
    }) =>
      [1, 2, 3].map((n) => ({
        content: `${args.where.materialId} part ${n}`,
        materialId: args.where.materialId,
      }))) as never);

    const hits = await withNamedMaterialHits(
      "Give me the solutions to Assignment 2 and Assignment 3.",
      "c1",
      [],
      instructor,
    );

    expect(hits.map((hit) => hit.content)).toEqual(["m-a2 part 1", "m-a3 part 1", "m-a2 part 2"]);
  });

  it("does not take a lecture deck named L15 for Lab 15", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([
      { id: "m-l15", title: "L15_nDArrays" },
    ] as never);

    const hits = await withNamedMaterialHits("When is Lab 15 due?", "c1", [], student);

    expect(hits).toEqual([]);
    expect(prisma.materialChunk.findMany).not.toHaveBeenCalled();
  });

  it("applies the student visibility gate", async () => {
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([] as never);

    const hits = await withNamedMaterialHits(ASK, "c1", [], student);

    expect(hits).toEqual([]);
    expect(vi.mocked(prisma.courseMaterial.findMany).mock.calls[0][0]?.where).toMatchObject({
      courseId: "c1",
      deletedAt: null,
      status: "READY",
      visibleToStudents: true,
    });
    expect(prisma.materialChunk.findMany).not.toHaveBeenCalled();
  });

  it("skips the database when the question names nothing or a hit already covers it", async () => {
    const covered = { ...searchHit, materialTitle: "Assignment 2 - Arrays" };

    expect(await withNamedMaterialHits("What is a ragged array?", "c1", [], instructor)).toEqual(
      [],
    );
    expect(await withNamedMaterialHits(ASK, "c1", [covered], instructor)).toEqual([covered]);
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
  });
});
