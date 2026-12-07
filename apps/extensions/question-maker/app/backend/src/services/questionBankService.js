/**
 * Question bank operations proxied to EduAI Core.
 * Local QM courses resolve via `Course.coreCourseId`.
 * Membership stores QM QuestionMetadata ids as externalQuestionId on Core.
 */
import { prisma } from "../config/database.js";
import {
  listQuestionBanksFromCore,
  createQuestionBankOnCore,
  updateQuestionBankOnCore,
  deleteQuestionBankOnCore,
  listQuestionBankMembershipsFromCore,
  addQuestionBankMembershipOnCore,
  addQuestionBankMembershipsOnCore,
  removeQuestionBankMembershipOnCore,
  moveQuestionBankMembershipOnCore,
  listQuestionBankIdsForQuestionOnCore,
} from "./coreApiService.js";

export const DEFAULT_BANK_NAME = "Course bank";
const SOURCE = "question-maker";

function coreError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function callCore(fn) {
  try {
    return await fn();
  } catch (error) {
    if (error.status) throw error;
    const status = error.status || error.response?.status || 502;
    const message =
      error.body?.error ||
      error.response?.data?.error ||
      error.response?.data?.message ||
      error.message ||
      "EduAI Core request failed";
    throw coreError(message, status);
  }
}

/**
 * Resolve a local QM course to its Core course CUID.
 * @param {number} localCourseId
 * @param {string} userId Core user CUID (used for ownership/access context)
 * @returns {Promise<{ localCourse: object, coreCourseId: string }>}
 */
export async function resolveCoreCourse(localCourseId, userId) {
  const parsedId = Number(localCourseId);
  if (!Number.isInteger(parsedId)) {
    throw coreError("Invalid course id", 400);
  }

  const localCourse = await prisma.course.findUnique({
    where: { id: parsedId },
  });
  if (!localCourse) {
    throw coreError("Course not found", 404);
  }

  // Prefer linked Core id; owner check is soft — routes use requireCourseAccess.
  if (!localCourse.coreCourseId) {
    throw coreError(
      "Course is not linked to EduAI Core. Link the course before managing question banks.",
      400,
    );
  }

  return { localCourse, coreCourseId: String(localCourse.coreCourseId) };
}

async function mapTopicsToCore(localCourseId, topicIds) {
  if (topicIds === undefined) return undefined;
  if (
    !Array.isArray(topicIds) ||
    topicIds.length > 100 ||
    topicIds.some((id) => typeof id !== "string" || !id.trim())
  ) {
    throw coreError("Expected up to 100 course topic IDs", 400);
  }
  const ids = [...new Set(topicIds)];
  if (!ids.length) return ids;
  const topics = await prisma.topics.findMany({
    where: { courseId: Number(localCourseId), id: { in: ids } },
    select: { coreTopicId: true },
  });
  if (topics.length !== ids.length || topics.some((topic) => !topic.coreTopicId)) {
    throw coreError("Bank topics must be linked to this course in Core", 400);
  }
  return topics.map((topic) => topic.coreTopicId);
}

async function mapBankTopicsFromCore(banks, localCourseId) {
  const coreIds = [...new Set(banks.flatMap((bank) => bank.topicIds ?? []))];
  if (!coreIds.length) return new Map();
  const topics = await prisma.topics.findMany({
    where: { courseId: Number(localCourseId), coreTopicId: { in: coreIds } },
    select: { id: true, coreTopicId: true },
  });
  return new Map(topics.map((topic) => [topic.coreTopicId, topic.id]));
}

/** Map Core bank JSON to the shape the QM frontend expects. */
function mapBank(bank, localCourseId, topicMap) {
  const result = {
    id: bank.id,
    courseId: localCourseId,
    name: bank.name,
    description: bank.description ?? null,
    isDefault: Boolean(bank.isDefault),
    createdAt: bank.createdAt,
    updatedAt: bank.updatedAt,
  };
  if (topicMap) {
    result.topicIds = (bank.topicIds ?? []).map((id) => topicMap.get(id)).filter(Boolean);
  }
  return result;
}

export async function ensureDefaultBank(localCourseId, userId) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = await callCore(() => listQuestionBanksFromCore(coreCourseId));
  const list = Array.isArray(payload?.banks) ? payload.banks : [];
  const defaultBank = list.find((b) => b.isDefault);
  if (!defaultBank) {
    throw coreError("Failed to ensure default question bank in Core", 500);
  }
  return mapBank(defaultBank, localCourseId);
}

export async function listBanks(localCourseId, userId) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = await callCore(() => listQuestionBanksFromCore(coreCourseId));
  const banks = Array.isArray(payload?.banks) ? payload.banks : [];
  const topicMap = await mapBankTopicsFromCore(banks, localCourseId);
  return banks.map((b) => mapBank(b, localCourseId, topicMap));
}

export async function createBank(localCourseId, userId, { name, description = null, topicIds }) {
  const trimmed = typeof name === "string" ? name.trim() : "";
  if (!trimmed) {
    throw coreError("Bank name is required", 400);
  }
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = { name: trimmed, description };
  if (topicIds !== undefined) payload.topicIds = await mapTopicsToCore(localCourseId, topicIds);
  const bank = await callCore(() => createQuestionBankOnCore(coreCourseId, payload));
  return mapBank(bank, localCourseId, await mapBankTopicsFromCore([bank], localCourseId));
}

export async function updateBank(localCourseId, userId, bankId, payload) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const { topicIds, ...update } = payload;
  if (topicIds !== undefined) update.topicIds = await mapTopicsToCore(localCourseId, topicIds);
  const bank = await callCore(() => updateQuestionBankOnCore(coreCourseId, bankId, update));
  return mapBank(bank, localCourseId, await mapBankTopicsFromCore([bank], localCourseId));
}

export async function deleteBank(localCourseId, userId, bankId, options = {}) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  return callCore(() =>
    deleteQuestionBankOnCore(coreCourseId, bankId, {
      moveMembershipsToBankId: options.moveMembershipsToBankId,
    }),
  );
}

export async function addQuestionToBank(
  localCourseId,
  userId,
  bankId,
  questionMetadataId,
  topicIds,
) {
  const question = await prisma.questionMetadata.findUnique({
    where: { id: Number(questionMetadataId) },
  });
  if (!question) {
    throw coreError("Question not found", 404);
  }
  if (Number(question.courseId) !== Number(localCourseId)) {
    throw coreError("Question and bank must belong to the same course", 400);
  }
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = { externalQuestionId: String(questionMetadataId), source: SOURCE };
  if (topicIds !== undefined) payload.topicIds = await mapTopicsToCore(localCourseId, topicIds);
  const membership = await callCore(() =>
    addQuestionBankMembershipOnCore(coreCourseId, bankId, payload),
  );
  return { membership, created: true };
}

/** Bulk Core membership add for Canvas bank sync. */
export async function addQuestionsToBank(localCourseId, userId, bankId, questionMetadataIds) {
  const ids = [
    ...new Set((questionMetadataIds || []).map(Number).filter((id) => Number.isInteger(id))),
  ];
  if (ids.length === 0) return { added: 0 };

  const questions = await prisma.questionMetadata.findMany({
    where: { id: { in: ids }, courseId: Number(localCourseId) },
    select: { id: true },
  });
  if (questions.length !== ids.length) {
    throw coreError("Question and bank must belong to the same course", 400);
  }

  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  return callCore(() =>
    addQuestionBankMembershipsOnCore(
      coreCourseId,
      bankId,
      ids.map((id) => ({
        externalQuestionId: String(id),
        source: SOURCE,
      })),
    ),
  );
}

export async function removeQuestionFromBank(localCourseId, userId, bankId, questionMetadataId) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  return callCore(() =>
    removeQuestionBankMembershipOnCore(coreCourseId, bankId, String(questionMetadataId), SOURCE),
  );
}

/** Move one question from `fromBankId` to `targetBankId` on Core in a single call. */
export async function moveQuestionToBank(
  localCourseId,
  userId,
  fromBankId,
  targetBankId,
  questionMetadataId,
) {
  const target = typeof targetBankId === "string" ? targetBankId.trim() : "";
  if (!target) {
    throw coreError("targetBankId is required", 400);
  }
  const question = await prisma.questionMetadata.findUnique({
    where: { id: Number(questionMetadataId) },
  });
  if (!question) {
    throw coreError("Question not found", 404);
  }
  if (Number(question.courseId) !== Number(localCourseId)) {
    throw coreError("Question and bank must belong to the same course", 400);
  }
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  return callCore(() =>
    moveQuestionBankMembershipOnCore(
      coreCourseId,
      String(fromBankId),
      String(questionMetadataId),
      target,
      SOURCE,
    ),
  );
}

/**
 * Core bank ids that already hold this question — lets the move/add picker rule out
 * targets before the user commits to one Core would reject as a duplicate.
 */
export async function listBankIdsForQuestion(localCourseId, userId, questionMetadataId) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = await callCore(() =>
    listQuestionBankIdsForQuestionOnCore(coreCourseId, String(questionMetadataId)),
  );
  return Array.isArray(payload?.bankIds) ? payload.bankIds.map(String) : [];
}

/**
 * Attach a newly created local question to one or more Core banks.
 */
export async function attachQuestionToBanks(localCourseId, userId, questionMetadataId, opts = {}) {
  let bankIds = [];
  if (Array.isArray(opts.questionBankIds) && opts.questionBankIds.length > 0) {
    // Deduped: Core treats a second add to the same bank as a conflict, not a no-op.
    bankIds = [...new Set(opts.questionBankIds.map(String).filter(Boolean))];
  } else if (opts.questionBankId != null && opts.questionBankId !== "") {
    bankIds = [String(opts.questionBankId)];
  }

  if (bankIds.length === 0) {
    const defaultBank = await ensureDefaultBank(localCourseId, userId);
    bankIds = [String(defaultBank.id)];
  }

  for (const bankId of bankIds) {
    try {
      await addQuestionToBank(localCourseId, userId, bankId, questionMetadataId);
    } catch (error) {
      // Already in that bank (e.g. a retry after a partial failure): the question is
      // where the caller asked for it, so this is attached, not a failure.
      if (error.status !== 409) throw error;
    }
  }
  return bankIds;
}

/**
 * External question ids that belong to a Core bank (for filtering local QM questions).
 */
export async function listExternalQuestionIdsForBank(localCourseId, userId, bankId) {
  const { coreCourseId } = await resolveCoreCourse(localCourseId, userId);
  const payload = await callCore(() => listQuestionBankMembershipsFromCore(coreCourseId, bankId));
  const memberships = Array.isArray(payload?.memberships) ? payload.memberships : [];
  return memberships
    .filter((m) => (m.source || SOURCE) === SOURCE)
    .map((m) => Number(m.externalQuestionId))
    .filter((id) => Number.isInteger(id));
}

/** @deprecated Core ensures default banks; no-op for API compatibility */
export async function backfillDefaultBanks() {
  return { coursesProcessed: 0, banksCreated: 0, membershipsCreated: 0 };
}
