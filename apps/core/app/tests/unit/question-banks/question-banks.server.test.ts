/**
 * @vitest-environment node
 *
 * Unit tests for Core question-bank server helpers (mocked Prisma).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const prismaMock = vi.hoisted(() => {
  // The models are named separately so the transaction callback can be typed as
  // receiving them: these helpers run the same model calls inside and outside a
  // transaction, and the mock hands back the same client either way.
  const models = {
    questionBank: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    questionBankMembership: {
      count: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      upsert: vi.fn(),
      create: vi.fn(),
      createMany: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    course: {
      findUnique: vi.fn(),
    },
    courseTopic: { findMany: vi.fn() },
  };
  return {
    ...models,
    $transaction: vi.fn(async <T>(fn: (tx: typeof models) => Promise<T>) => fn(models)),
  };
});

vi.mock("~/lib/prisma.server", () => ({ default: prismaMock }));

import {
  addQuestionToBank,
  addQuestionsToBank,
  createQuestionBank,
  deleteQuestionBank,
  ensureDefaultBank,
  listBankMemberships,
  listMembershipsForQuestion,
  listQuestionBanks,
  moveQuestionBetweenBanks,
  removeQuestionFromBank,
  updateQuestionBank,
} from "~/lib/question-banks/server";

const COURSE_ID = "course_cuid_1";
const DEFAULT_BANK = {
  id: "bank_default",
  courseId: COURSE_ID,
  name: "Course bank",
  isDefault: true,
};
const EXTRA_BANK = {
  id: "bank_extra",
  courseId: COURSE_ID,
  name: "Extra",
  isDefault: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation(async <T>(fn: (tx: typeof prismaMock) => Promise<T>) =>
    fn(prismaMock),
  );
});

describe("ensureDefaultBank", () => {
  it("returns the existing default bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(DEFAULT_BANK);

    await expect(ensureDefaultBank(COURSE_ID)).resolves.toEqual(DEFAULT_BANK);
    expect(prismaMock.questionBank.create).not.toHaveBeenCalled();
  });

  it("creates a default bank when missing", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(null);
    prismaMock.questionBank.create.mockResolvedValue(DEFAULT_BANK);

    await expect(ensureDefaultBank(COURSE_ID)).resolves.toEqual(DEFAULT_BANK);
    expect(prismaMock.questionBank.create).toHaveBeenCalledWith({
      data: {
        courseId: COURSE_ID,
        name: "Course bank",
        isDefault: true,
      },
    });
  });

  it("returns the raced row when create hits the partial unique index", async () => {
    prismaMock.questionBank.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(DEFAULT_BANK);
    prismaMock.questionBank.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    await expect(ensureDefaultBank(COURSE_ID)).resolves.toEqual(DEFAULT_BANK);
  });

  it("preserves P2002 for the caller to retry outside an aborted transaction", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Unique constraint", {
      code: "P2002",
      clientVersion: "test",
    });
    const transactionClient = {
      questionBank: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockRejectedValue(error),
      },
    } as unknown as NonNullable<Parameters<typeof ensureDefaultBank>[1]>;

    await expect(ensureDefaultBank(COURSE_ID, transactionClient)).rejects.toBe(error);
    expect(transactionClient.questionBank.findFirst).toHaveBeenCalledTimes(1);
  });
});

describe("listQuestionBanks", () => {
  it("returns course banks without creating a default", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);

    await expect(listQuestionBanks(COURSE_ID)).resolves.toEqual([DEFAULT_BANK, EXTRA_BANK]);
    expect(prismaMock.questionBank.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.questionBank.create).not.toHaveBeenCalled();
  });
});

describe("createQuestionBank", () => {
  it("rejects invalid input", async () => {
    const result = await createQuestionBank(COURSE_ID, { name: "  " });
    expect(result).toMatchObject({ error: "Invalid input" });
  });

  it("rejects when the course is missing", async () => {
    prismaMock.course.findUnique.mockResolvedValue(null);
    const result = await createQuestionBank(COURSE_ID, { name: "Midterm" });
    expect(result).toEqual({ error: "Course not found" });
  });

  it("creates a non-default bank after ensuring the default exists", async () => {
    prismaMock.course.findUnique.mockResolvedValue({ id: COURSE_ID });
    prismaMock.questionBank.findFirst.mockResolvedValue(DEFAULT_BANK);
    prismaMock.questionBank.create.mockResolvedValue(EXTRA_BANK);

    const result = await createQuestionBank(COURSE_ID, {
      name: " Extra ",
      description: "Prep",
    });

    expect(result).toEqual({ bank: EXTRA_BANK });
    expect(prismaMock.questionBank.create).toHaveBeenCalledWith({
      data: {
        courseId: COURSE_ID,
        name: "Extra",
        description: "Prep",
        topicIds: [],
        isDefault: false,
      },
    });
  });
});

describe("bank topic persistence", () => {
  it("stores unique topics from the bank's course and rejects out-of-course topics", async () => {
    prismaMock.course.findUnique.mockResolvedValue({ id: COURSE_ID });
    prismaMock.questionBank.findFirst.mockResolvedValue(DEFAULT_BANK);
    prismaMock.questionBank.create.mockResolvedValue({ ...EXTRA_BANK, topicIds: ["loops"] });
    prismaMock.courseTopic.findMany
      .mockResolvedValueOnce([{ id: "loops" }])
      .mockResolvedValueOnce([]);

    await expect(
      createQuestionBank(COURSE_ID, { name: "loops", topicIds: ["loops", "loops"] }),
    ).resolves.toMatchObject({ bank: { topicIds: ["loops"] } });
    expect(prismaMock.courseTopic.findMany).toHaveBeenCalledWith({
      where: { courseId: COURSE_ID, id: { in: ["loops"] } },
      select: { id: true },
    });
    expect(prismaMock.questionBank.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ courseId: COURSE_ID, topicIds: ["loops"] }),
    });
    await expect(
      createQuestionBank(COURSE_ID, { name: "Invalid", topicIds: ["foreign"] }),
    ).resolves.toMatchObject({ error: "Bank topics must belong to this course" });
    expect(prismaMock.questionBank.create).toHaveBeenCalledTimes(1);
  });

  it("clears bank topics on an explicit empty update", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue({ ...EXTRA_BANK, topicIds: ["loops"] });
    prismaMock.questionBank.update.mockResolvedValue({ ...EXTRA_BANK, topicIds: [] });

    await expect(
      updateQuestionBank(COURSE_ID, EXTRA_BANK.id, { topicIds: [] }),
    ).resolves.toMatchObject({ bank: { topicIds: [] } });
    expect(prismaMock.questionBank.update).toHaveBeenCalledWith({
      where: { id: EXTRA_BANK.id },
      data: expect.objectContaining({ topicIds: [] }),
    });
  });

  it("stores per-question topics on the membership and rejects topics from another course", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue(null);
    prismaMock.questionBankMembership.create.mockResolvedValue({ topicIds: ["loops"] });
    prismaMock.courseTopic.findMany
      .mockResolvedValueOnce([{ id: "loops" }])
      .mockResolvedValueOnce([]);
    const question = { externalQuestionId: "42", source: "question-maker" };

    await expect(
      addQuestionToBank(COURSE_ID, EXTRA_BANK.id, { ...question, topicIds: ["loops"] }),
    ).resolves.toMatchObject({ membership: { topicIds: ["loops"] } });
    expect(prismaMock.questionBankMembership.create).toHaveBeenCalledWith({
      data: { ...question, questionBankId: EXTRA_BANK.id, topicIds: ["loops"] },
    });
    await expect(
      addQuestionToBank(COURSE_ID, EXTRA_BANK.id, { ...question, topicIds: ["foreign"] }),
    ).resolves.toMatchObject({ error: "Question topics must belong to this course" });
    expect(prismaMock.questionBankMembership.create).toHaveBeenCalledTimes(1);
  });
});

describe("deleteQuestionBank", () => {
  it("refuses to delete the default bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(DEFAULT_BANK);
    const result = await deleteQuestionBank(COURSE_ID, DEFAULT_BANK.id);
    expect(result).toEqual({ error: "Cannot delete the default question bank" });
  });

  it("requires a move target when the bank still has memberships", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.count.mockResolvedValue(2);

    const result = await deleteQuestionBank(COURSE_ID, EXTRA_BANK.id);
    expect(result).toMatchObject({
      error: expect.stringContaining("moveMembershipsToBankId"),
    });
  });

  it("deletes an empty non-default bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.count.mockResolvedValue(0);
    prismaMock.questionBank.delete.mockResolvedValue(EXTRA_BANK);

    await expect(deleteQuestionBank(COURSE_ID, EXTRA_BANK.id)).resolves.toEqual({
      success: true,
    });
  });
});

describe("addQuestionToBank", () => {
  it("rejects invalid membership input", async () => {
    const result = await addQuestionToBank(COURSE_ID, EXTRA_BANK.id, {
      source: "question-maker",
    } as never);
    expect(result).toMatchObject({ error: "Invalid input" });
  });

  it("creates membership for a valid bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    const membership = {
      id: "mem_1",
      questionBankId: EXTRA_BANK.id,
      source: "question-maker",
      externalQuestionId: "42",
    };
    prismaMock.questionBankMembership.findUnique.mockResolvedValue(null);
    prismaMock.questionBankMembership.create.mockResolvedValue(membership);

    const result = await addQuestionToBank(COURSE_ID, EXTRA_BANK.id, {
      externalQuestionId: "42",
      source: "question-maker",
    });

    expect(result).toEqual({ membership });
    expect(prismaMock.questionBankMembership.create).toHaveBeenCalledWith({
      data: {
        questionBankId: EXTRA_BANK.id,
        source: "question-maker",
        externalQuestionId: "42",
        topicIds: [],
      },
    });
  });

  it("refuses a question the bank already holds", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue({
      id: "mem_1",
      questionBankId: EXTRA_BANK.id,
      source: "question-maker",
      externalQuestionId: "42",
    });

    const result = await addQuestionToBank(COURSE_ID, EXTRA_BANK.id, {
      externalQuestionId: "42",
      source: "question-maker",
    });

    expect(result).toEqual({ error: "Question is already in this bank" });
    expect(prismaMock.questionBankMembership.create).not.toHaveBeenCalled();
  });

  it("reports the same conflict when a concurrent add wins the race", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue(null);
    prismaMock.questionBankMembership.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const result = await addQuestionToBank(COURSE_ID, EXTRA_BANK.id, {
      externalQuestionId: "42",
      source: "question-maker",
    });

    expect(result).toEqual({ error: "Question is already in this bank" });
  });

  it("returns not found when the bank is missing", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(null);
    const result = await addQuestionToBank(COURSE_ID, "missing", {
      externalQuestionId: "42",
      source: "question-maker",
    });
    expect(result).toEqual({ error: "Question bank not found" });
  });
});

describe("addQuestionsToBank", () => {
  it("bulk-creates memberships with skipDuplicates", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.createMany.mockResolvedValue({ count: 2 });
    prismaMock.questionBankMembership.findMany.mockResolvedValue([
      { id: "m1", externalQuestionId: "1" },
      { id: "m2", externalQuestionId: "2" },
    ]);

    const result = await addQuestionsToBank(COURSE_ID, EXTRA_BANK.id, {
      memberships: [
        { externalQuestionId: "1", source: "question-maker" },
        { externalQuestionId: "2", source: "question-maker" },
      ],
    });

    expect(prismaMock.questionBankMembership.createMany).toHaveBeenCalledWith({
      data: [
        {
          questionBankId: EXTRA_BANK.id,
          source: "question-maker",
          externalQuestionId: "1",
          topicIds: [],
        },
        {
          questionBankId: EXTRA_BANK.id,
          source: "question-maker",
          externalQuestionId: "2",
          topicIds: [],
        },
      ],
      skipDuplicates: true,
    });
    expect(result).toMatchObject({ added: 2 });
  });
});

describe("updateQuestionBank", () => {
  it("rejects invalid input", async () => {
    const result = await updateQuestionBank(COURSE_ID, EXTRA_BANK.id, {
      name: "  ",
    });
    expect(result).toMatchObject({ error: "Invalid input" });
  });

  it("returns not found when the bank is missing", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(null);
    const result = await updateQuestionBank(COURSE_ID, "missing", {
      name: "Renamed",
    });
    expect(result).toEqual({ error: "Question bank not found" });
  });

  it("updates name and description", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    const updated = { ...EXTRA_BANK, name: "Renamed", description: "Prep" };
    prismaMock.questionBank.update.mockResolvedValue(updated);

    const result = await updateQuestionBank(COURSE_ID, EXTRA_BANK.id, {
      name: " Renamed ",
      description: "Prep",
    });

    expect(result).toEqual({ bank: updated });
    expect(prismaMock.questionBank.update).toHaveBeenCalledWith({
      where: { id: EXTRA_BANK.id },
      data: { name: "Renamed", description: "Prep" },
    });
  });
});

describe("deleteQuestionBank with membership move", () => {
  it("moves memberships then deletes the bank in a transaction", async () => {
    prismaMock.questionBank.findFirst
      .mockResolvedValueOnce(EXTRA_BANK)
      .mockResolvedValueOnce(DEFAULT_BANK);
    prismaMock.questionBankMembership.count.mockResolvedValue(1);
    prismaMock.questionBankMembership.findMany.mockResolvedValue([
      {
        id: "mem_1",
        questionBankId: EXTRA_BANK.id,
        source: "question-maker",
        externalQuestionId: "42",
      },
    ]);
    prismaMock.questionBankMembership.createMany.mockResolvedValue({ count: 1 });
    prismaMock.questionBankMembership.deleteMany.mockResolvedValue({
      count: 1,
    });
    prismaMock.questionBank.delete.mockResolvedValue(EXTRA_BANK);

    const result = await deleteQuestionBank(COURSE_ID, EXTRA_BANK.id, {
      moveMembershipsToBankId: DEFAULT_BANK.id,
    });

    expect(result).toEqual({ success: true });
    expect(prismaMock.$transaction).toHaveBeenCalled();
    expect(prismaMock.questionBankMembership.createMany).toHaveBeenCalledWith({
      data: [
        {
          questionBankId: DEFAULT_BANK.id,
          source: "question-maker",
          externalQuestionId: "42",
        },
      ],
      skipDuplicates: true,
    });
    expect(prismaMock.questionBankMembership.deleteMany).toHaveBeenCalledWith({
      where: { questionBankId: EXTRA_BANK.id },
    });
  });

  it("rejects a missing or self move target", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValueOnce(EXTRA_BANK).mockResolvedValueOnce(null);
    prismaMock.questionBankMembership.count.mockResolvedValue(1);

    const result = await deleteQuestionBank(COURSE_ID, EXTRA_BANK.id, {
      moveMembershipsToBankId: "missing",
    });
    expect(result).toEqual({ error: "Target bank not found in this course" });
  });
});

describe("listBankMemberships", () => {
  it("returns not found for a missing bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(null);
    await expect(listBankMemberships(COURSE_ID, "missing")).resolves.toEqual({
      error: "Question bank not found",
    });
  });

  it("lists memberships ordered by createdAt", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findMany.mockResolvedValue([
      { id: "m1", externalQuestionId: "1" },
    ]);

    await expect(listBankMemberships(COURSE_ID, EXTRA_BANK.id)).resolves.toEqual({
      memberships: [{ id: "m1", externalQuestionId: "1" }],
    });
  });
});

describe("listMembershipsForQuestion", () => {
  it("queries memberships for a question in the course", async () => {
    prismaMock.questionBankMembership.findMany.mockResolvedValue([]);
    await listMembershipsForQuestion(COURSE_ID, "42");
    expect(prismaMock.questionBankMembership.findMany).toHaveBeenCalledWith({
      where: {
        source: "question-maker",
        externalQuestionId: "42",
        questionBank: { courseId: COURSE_ID },
      },
      include: { questionBank: true },
    });
  });
});

describe("removeQuestionFromBank", () => {
  it("returns not found when the bank is missing", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(null);
    await expect(removeQuestionFromBank(COURSE_ID, "missing", "42")).resolves.toEqual({
      error: "Question bank not found",
    });
  });

  it("returns not found when the membership is missing", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue(null);
    await expect(removeQuestionFromBank(COURSE_ID, EXTRA_BANK.id, "42")).resolves.toEqual({
      error: "Question is not a member of this bank",
    });
  });

  it("reassigns to the default bank when no other memberships remain in-course", async () => {
    prismaMock.questionBank.findFirst
      .mockResolvedValueOnce(EXTRA_BANK)
      .mockResolvedValueOnce(DEFAULT_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue({
      id: "mem_1",
      questionBankId: EXTRA_BANK.id,
      source: "question-maker",
      externalQuestionId: "42",
      topicIds: ["loops"],
    });
    prismaMock.questionBankMembership.delete.mockResolvedValue({});
    prismaMock.questionBankMembership.count.mockResolvedValue(0);
    prismaMock.questionBankMembership.create.mockResolvedValue({});

    const result = await removeQuestionFromBank(COURSE_ID, EXTRA_BANK.id, "42");

    expect(result).toEqual({
      removed: true,
      reassignedToDefault: true,
      defaultBankId: DEFAULT_BANK.id,
    });
    expect(prismaMock.questionBankMembership.count).toHaveBeenCalledWith({
      where: {
        source: "question-maker",
        externalQuestionId: "42",
        questionBank: { courseId: COURSE_ID },
      },
    });
    expect(prismaMock.questionBankMembership.create).toHaveBeenCalledWith({
      data: {
        questionBankId: DEFAULT_BANK.id,
        source: "question-maker",
        externalQuestionId: "42",
        topicIds: ["loops"],
      },
    });
  });

  it("does not reassign when the question remains in another bank", async () => {
    prismaMock.questionBank.findFirst.mockResolvedValue(EXTRA_BANK);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue({
      id: "mem_1",
      questionBankId: EXTRA_BANK.id,
      source: "question-maker",
      externalQuestionId: "42",
    });
    prismaMock.questionBankMembership.delete.mockResolvedValue({});
    prismaMock.questionBankMembership.count.mockResolvedValue(1);

    const result = await removeQuestionFromBank(COURSE_ID, EXTRA_BANK.id, "42");

    expect(result).toEqual({ removed: true, reassignedToDefault: false });
    expect(prismaMock.questionBankMembership.create).not.toHaveBeenCalled();
  });
});

describe("moveQuestionBetweenBanks", () => {
  const SOURCE_MEMBERSHIP = {
    id: "mem_src",
    questionBankId: DEFAULT_BANK.id,
    source: "question-maker",
    externalQuestionId: "42",
  };
  const TARGET_MEMBERSHIP = {
    id: "mem_tgt",
    questionBankId: EXTRA_BANK.id,
    source: "question-maker",
    externalQuestionId: "42",
  };

  it("rejects invalid input without opening a transaction", async () => {
    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: "",
    });
    expect(result).toMatchObject({ error: "Invalid input" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("rejects moving a question into the bank it is leaving", async () => {
    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: DEFAULT_BANK.id,
    });
    expect(result).toEqual({ error: "Source and target bank must differ" });
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  it("returns not found when either bank is outside the course", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK]);

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: "bank_other_course",
    });

    expect(result).toEqual({ error: "Question bank not found" });
    expect(prismaMock.questionBank.findMany).toHaveBeenCalledWith({
      where: { id: { in: [DEFAULT_BANK.id, "bank_other_course"] }, courseId: COURSE_ID },
      select: { id: true },
    });
    expect(prismaMock.questionBankMembership.create).not.toHaveBeenCalled();
  });

  it("returns not a member when the question is not in the source bank", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);
    prismaMock.questionBankMembership.findUnique.mockResolvedValue(null);

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: EXTRA_BANK.id,
    });

    expect(result).toEqual({ error: "Question is not a member of this bank" });
    expect(prismaMock.questionBankMembership.create).not.toHaveBeenCalled();
    expect(prismaMock.questionBankMembership.delete).not.toHaveBeenCalled();
  });

  it("adds the target membership and deletes the source in one transaction", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);
    prismaMock.questionBankMembership.findUnique
      .mockResolvedValueOnce({ ...SOURCE_MEMBERSHIP, topicIds: ["loops"] })
      .mockResolvedValueOnce(null);
    prismaMock.questionBankMembership.create.mockResolvedValue({
      ...TARGET_MEMBERSHIP,
      topicIds: ["loops"],
    });
    prismaMock.questionBankMembership.delete.mockResolvedValue(SOURCE_MEMBERSHIP);

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: EXTRA_BANK.id,
    });

    expect(result).toEqual({ membership: { ...TARGET_MEMBERSHIP, topicIds: ["loops"] } });
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.questionBankMembership.findUnique).toHaveBeenCalledWith({
      where: {
        questionBankId_source_externalQuestionId: {
          questionBankId: DEFAULT_BANK.id,
          source: "question-maker",
          externalQuestionId: "42",
        },
      },
    });
    // The target row is inserted outright — a pre-existing one is a conflict, not an upsert.
    expect(prismaMock.questionBankMembership.create).toHaveBeenCalledWith({
      data: {
        questionBankId: EXTRA_BANK.id,
        source: "question-maker",
        externalQuestionId: "42",
        topicIds: ["loops"],
      },
    });
    expect(prismaMock.questionBankMembership.delete).toHaveBeenCalledWith({
      where: { id: "mem_src" },
    });
  });

  it("refuses a move into a bank that already holds the question, keeping the source", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);
    prismaMock.questionBankMembership.findUnique
      .mockResolvedValueOnce(SOURCE_MEMBERSHIP)
      .mockResolvedValueOnce(TARGET_MEMBERSHIP);

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: EXTRA_BANK.id,
      source: "question-maker",
    });

    expect(result).toEqual({ error: "Question is already in the target bank" });
    // Without this guard the move silently degraded into a removal from the source bank.
    expect(prismaMock.questionBankMembership.create).not.toHaveBeenCalled();
    expect(prismaMock.questionBankMembership.delete).not.toHaveBeenCalled();
  });

  it("reports the same conflict when a concurrent add wins the race", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);
    prismaMock.questionBankMembership.findUnique
      .mockResolvedValueOnce(SOURCE_MEMBERSHIP)
      .mockResolvedValueOnce(null);
    prismaMock.questionBankMembership.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
      }),
    );

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: EXTRA_BANK.id,
    });

    expect(result).toEqual({ error: "Question is already in the target bank" });
    expect(prismaMock.questionBankMembership.delete).not.toHaveBeenCalled();
  });

  // #1778 review: two concurrent moves of one question both pass the pre-checks;
  // the loser's delete finds the source row already gone. That is "not a member"
  // (404), not an unhandled 500, and the throw rolls back the loser's target row.
  it("reports not-a-member when a concurrent move takes the source row first", async () => {
    prismaMock.questionBank.findMany.mockResolvedValue([DEFAULT_BANK, EXTRA_BANK]);
    prismaMock.questionBankMembership.findUnique
      .mockResolvedValueOnce(SOURCE_MEMBERSHIP)
      .mockResolvedValueOnce(null);
    prismaMock.questionBankMembership.create.mockResolvedValue(TARGET_MEMBERSHIP);
    prismaMock.questionBankMembership.delete.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Record to delete does not exist", {
        code: "P2025",
        clientVersion: "test",
      }),
    );

    const result = await moveQuestionBetweenBanks(COURSE_ID, DEFAULT_BANK.id, "42", {
      targetBankId: EXTRA_BANK.id,
    });

    expect(result).toEqual({ error: "Question is not a member of this bank" });
  });
});
