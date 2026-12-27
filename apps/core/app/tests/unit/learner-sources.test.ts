// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("~/lib/prisma.server", () => ({
  default: {
    courseTopicSource: { findMany: vi.fn() },
    courseMaterial: { findMany: vi.fn() },
    canvasMaterialExclusion: { findMany: vi.fn() },
  },
}));
vi.mock("~/lib/auth/course-access.server", () => ({
  resolveCourseAccessGate: vi.fn(),
}));

import prisma from "~/lib/prisma.server";
import { resolveCourseAccessGate } from "~/lib/auth/course-access.server";
import {
  ASSIGNMENT_EXCERPT_LABEL,
  LEARNER_EXCERPT_FALLBACK_LABEL,
  SOLUTION_EXCERPT_LABEL,
  learnerCitableHits,
  learnerExcerptHeader,
  learnerTopicLabels,
  loadLearnerTopicsByMaterial,
  loadVisibleLearnerMaterialTitles,
  readerSeesMaterialFiles,
  toLearnerRagHits,
} from "~/lib/chat/learner-sources.server";

const HITS = [
  {
    content: "Lab 14 is due Nov 20.",
    similarity: 0.9,
    materialTitle: "L14.pdf",
    materialId: "m14",
  },
  { content: "Week 1 intro.", similarity: 0.6, materialTitle: "W1.pdf", materialId: "m1" },
  { content: "Hand-built hit.", similarity: 0.5, materialTitle: "secret.pdf" },
];
const TOPICS = new Map([
  ["m14", ["Data cleaning", "Labs"]],
  ["m1", ["Labs"]],
]);

beforeEach(() => vi.clearAllMocks());

describe("learner labels (#1963)", () => {
  it("lists each accepted topic once, in first-seen order", () => {
    expect(learnerTopicLabels(HITS, TOPICS)).toEqual(["Data cleaning", "Labs"]);
  });

  it("heads an excerpt with its topics, or a neutral label, never the file", () => {
    const header = learnerExcerptHeader(TOPICS);

    expect(header(HITS[0])).toBe("**Source 1** · **Topics**: Data cleaning, Labs\n");
    expect(header(HITS[2])).toBe(`**Source 2** · ${LEARNER_EXCERPT_FALLBACK_LABEL}\n`);
    expect(HITS.map(header).join("")).not.toMatch(/\.pdf/);
  });

  it("numbers each file once so decks can be told apart (#2240)", () => {
    const header = learnerExcerptHeader(TOPICS);
    const sameFile = { ...HITS[0], content: "Another slide." };

    expect(header(HITS[0])).toMatch(/^\*\*Source 1\*\*/);
    expect(header(HITS[2])).toMatch(/^\*\*Source 2\*\*/);
    expect(header(sameFile)).toMatch(/^\*\*Source 1\*\*/);
  });

  it("gives a capped copy its own hit's number when two hits share an opening", () => {
    const header = learnerExcerptHeader(TOPICS);
    const disclaimer = "Note: this excerpt is provided for study purposes only. ".repeat(2);
    const first = {
      content: `${disclaimer}Loops repeat code.`,
      similarity: 0.5,
      materialTitle: "",
    };
    const second = {
      content: `${disclaimer}Arrays hold values.`,
      similarity: 0.5,
      materialTitle: "",
    };
    header(first);
    header(second);

    const cappedSecond = {
      ...second,
      content: `${disclaimer.slice(0, 40)}…`,
      fullContent: second.content,
    };
    expect(header(cappedSecond)).toMatch(/^\*\*Source 2\*\*/);
  });

  it("numbers two file-less hits apart even when they open the same way", () => {
    const header = learnerExcerptHeader(TOPICS);
    const disclaimer = "Note: this excerpt is provided for study purposes only. ".repeat(2);
    const first = {
      content: `${disclaimer}Loops repeat code.`,
      similarity: 0.5,
      materialTitle: "",
    };
    const second = {
      content: `${disclaimer}Arrays hold values.`,
      similarity: 0.5,
      materialTitle: "",
    };

    expect(header(first)).toMatch(/^\*\*Source 1\*\*/);
    expect(header(second)).toMatch(/^\*\*Source 2\*\*/);
  });

  it("keeps a file-less hit's number when the cap cuts it short", () => {
    const header = learnerExcerptHeader(TOPICS);
    const loose = { content: "x".repeat(200), similarity: 0.5, materialTitle: "" };

    expect(header(HITS[0])).toMatch(/^\*\*Source 1\*\*/);
    expect(header(loose)).toMatch(/^\*\*Source 2\*\*/);
    expect(
      header({ ...loose, content: `${"x".repeat(120)}…`, fullContent: loose.content }),
    ).toMatch(/^\*\*Source 2\*\*/);
  });

  it("marks the deck the student named and where it ends", () => {
    const header = learnerExcerptHeader(TOPICS);
    const named = { ...HITS[0], namedInQuestion: true, lastOfMaterial: true };

    expect(header(named)).toBe(
      "**Source 1** · named in the question · last slides · **Topics**: Data cleaning, Labs\n",
    );
  });

  it("turns tool hits into topic-labelled hits with no file title", () => {
    const learnerHits = toLearnerRagHits(HITS, TOPICS);

    expect(learnerHits[0]).toEqual({
      content: "Lab 14 is due Nov 20.",
      similarity: 0.9,
      topics: ["Data cleaning", "Labs"],
    });
    expect(learnerHits[2].topics).toEqual([]);
    expect(JSON.stringify(learnerHits)).not.toMatch(/\.pdf|materialTitle|materialId/);
  });
});

describe("material categories on a student turn (#1910)", () => {
  const assignment = { ...HITS[0], category: "ASSIGNMENT" as const };
  const solution = { ...HITS[0], category: "SOLUTION" as const };
  const unsure = { ...HITS[0], category: "UNSURE" as const };
  const lecture = { ...HITS[0], category: "LECTURE" as const };

  it("labels an assignment excerpt so the model guides instead of solving", () => {
    expect(learnerExcerptHeader(TOPICS)(assignment)).toBe(
      `**Source 1** · **Topics**: Data cleaning, Labs · ${ASSIGNMENT_EXCERPT_LABEL}\n`,
    );
  });

  it("labels a solution excerpt as an instructor reference never to reveal", () => {
    expect(learnerExcerptHeader(TOPICS)(solution)).toBe(
      `**Source 1** · **Topics**: Data cleaning, Labs · ${SOLUTION_EXCERPT_LABEL}\n`,
    );
    expect(SOLUTION_EXCERPT_LABEL).toMatch(/never reveal/i);
  });

  it("treats an unsure excerpt like an assignment", () => {
    expect(learnerExcerptHeader(TOPICS)(unsure)).toBe(
      `**Source 1** · **Topics**: Data cleaning, Labs · ${ASSIGNMENT_EXCERPT_LABEL}\n`,
    );
  });

  it("leaves a lecture excerpt unlabelled", () => {
    expect(learnerExcerptHeader(TOPICS)(lecture)).toBe(
      "**Source 1** · **Topics**: Data cleaning, Labs\n",
    );
  });

  it("shows topics only from lecture material as the student's sources", () => {
    const lab = { ...HITS[0], category: "LECTURE" as const };
    const week1 = { ...HITS[1], category: "LECTURE" as const };
    const topics = new Map([
      ["m14", ["Data cleaning"]],
      ["m1", ["Labs"]],
      ["m-a", ["Assignments"]],
      ["m-s", ["Answer keys"]],
      ["m-u", ["Unsorted"]],
    ]);
    const hits = [
      { ...HITS[0], materialId: "m-a", category: "ASSIGNMENT" as const },
      { ...HITS[0], materialId: "m-s", category: "SOLUTION" as const },
      { ...HITS[0], materialId: "m-u", category: "UNSURE" as const },
      lab,
      week1,
    ];

    expect(learnerTopicLabels(hits, topics)).toEqual(["Data cleaning", "Labs"]);
  });

  it("keeps only lecture hits (and uncategorised hand-built ones) as citable", () => {
    expect(learnerCitableHits([assignment, solution, unsure, lecture, HITS[2]])).toEqual([
      lecture,
      HITS[2],
    ]);
  });

  it("carries the same guidance on a student's tool result", () => {
    const [a, s, u, l] = toLearnerRagHits([assignment, solution, unsure, lecture], TOPICS);

    expect(ASSIGNMENT_EXCERPT_LABEL).toMatch(/do not solve/i);
    expect(a.use).toBe(ASSIGNMENT_EXCERPT_LABEL);
    expect(s.use).toBe(SOLUTION_EXCERPT_LABEL);
    expect(u.use).toBe(ASSIGNMENT_EXCERPT_LABEL);
    expect(l).not.toHaveProperty("use");
  });
});

describe("loadLearnerTopicsByMaterial (#1963)", () => {
  it("asks only for accepted topics of the hits' materials in this course", async () => {
    vi.mocked(prisma.courseTopicSource.findMany).mockResolvedValue([
      { materialId: "m14", topic: { name: "Data cleaning" } },
      { materialId: "m14", topic: { name: "Labs" } },
    ] as never);

    const topics = await loadLearnerTopicsByMaterial("course-1", HITS);

    expect(topics.get("m14")).toEqual(["Data cleaning", "Labs"]);
    expect(prisma.courseTopicSource.findMany).toHaveBeenCalledWith({
      where: {
        materialId: { in: ["m14", "m1"] },
        topic: {
          courseId: "course-1",
          deletedAt: null,
          reviewStatus: "ACCEPTED",
          visibleToStudents: true,
          name: { not: "Uncategorized" },
        },
      },
      select: { materialId: true, topic: { select: { name: true } } },
      orderBy: { topic: { name: "asc" } },
    });
  });

  it("skips the query when no hit names a material", async () => {
    const topics = await loadLearnerTopicsByMaterial("course-1", [HITS[2]]);

    expect(topics.size).toBe(0);
    expect(prisma.courseTopicSource.findMany).not.toHaveBeenCalled();
  });

  it("returns no topics rather than failing the turn when the lookup throws", async () => {
    vi.mocked(prisma.courseTopicSource.findMany).mockRejectedValue(new Error("db down"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const topics = await loadLearnerTopicsByMaterial("course-1", HITS);

    expect(topics.size).toBe(0);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("readerSeesMaterialFiles (#1963)", () => {
  // Whose chat it is no longer matters: every reader is checked in its course.
  const chatIn = (courseId: string | null) => ({ chat: { courseId } });

  it("lets an admin see files without a lookup", async () => {
    expect(await readerSeesMaterialFiles({ id: "a", role: "ADMIN" }, chatIn("c1"))).toBe(true);
    expect(resolveCourseAccessGate).not.toHaveBeenCalled();
  });

  it("shows files to staff overseeing a student's chat in their course", async () => {
    vi.mocked(resolveCourseAccessGate).mockResolvedValue({
      course: { id: "c1" },
      access: { level: "instructor", rank: 2 },
    } as never);

    expect(await readerSeesMaterialFiles({ id: "i", role: "INSTRUCTOR" }, chatIn("c1"))).toBe(true);
  });

  it("hides files from a non-owner who is a student in the chat's course", async () => {
    // Oversight never lets a student read another's chat today; this pins that a
    // future sharing rule could not show them file names either.
    vi.mocked(resolveCourseAccessGate).mockResolvedValue({
      course: { id: "c1" },
      access: { level: "student", rank: 0 },
    } as never);

    expect(await readerSeesMaterialFiles({ id: "s2", role: "STUDENT" }, chatIn("c1"))).toBe(false);
  });

  it("hides files from an owner who is a student in the chat's course", async () => {
    vi.mocked(resolveCourseAccessGate).mockResolvedValue({
      course: { id: "c1" },
      access: { level: "student", rank: 0 },
    } as never);

    expect(await readerSeesMaterialFiles({ id: "s", role: "STUDENT" }, chatIn("c1"))).toBe(false);
  });

  it("shows files to an owner who is staff in the chat's course (a TA's own chat)", async () => {
    vi.mocked(resolveCourseAccessGate).mockResolvedValue({
      course: { id: "c1" },
      access: { level: "ta", rank: 1 },
    } as never);

    expect(await readerSeesMaterialFiles({ id: "t", role: "STUDENT" }, chatIn("c1"))).toBe(true);
  });

  it("hides files from an owner whose chat no longer has a course (course deleted)", async () => {
    expect(await readerSeesMaterialFiles({ id: "s", role: "STUDENT" }, chatIn(null))).toBe(false);
    expect(resolveCourseAccessGate).not.toHaveBeenCalled();
  });

  it("hides files from an owner who has lost course access", async () => {
    vi.mocked(resolveCourseAccessGate).mockResolvedValue({
      course: { id: "c1" },
      access: null,
    } as never);

    expect(await readerSeesMaterialFiles({ id: "s", role: "STUDENT" }, chatIn("c1"))).toBe(false);
  });
});

describe("loadVisibleLearnerMaterialTitles (#2304)", () => {
  it("reads only the course's files a student may see", async () => {
    vi.mocked(prisma.canvasMaterialExclusion.findMany).mockResolvedValue([]);
    vi.mocked(prisma.courseMaterial.findMany).mockResolvedValue([{ title: "L14.pdf " }] as never);

    expect(await loadVisibleLearnerMaterialTitles("c1")).toEqual(new Set(["L14.pdf"]));
    expect(prisma.courseMaterial.findMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        courseId: "c1",
        deletedAt: null,
        visibleToStudents: true,
        // #1910: a stored "Based on" label for a non-lecture file is never shown.
        category: "LECTURE",
      }),
      select: { title: true },
    });
  });

  it("shows no file for a chat with no course", async () => {
    expect(await loadVisibleLearnerMaterialTitles(null)).toEqual(new Set());
    expect(prisma.courseMaterial.findMany).not.toHaveBeenCalled();
  });
});
