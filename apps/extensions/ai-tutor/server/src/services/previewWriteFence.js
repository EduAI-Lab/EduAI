/** Coordinate Tutor's final learner writes and Core's purge without holding a transaction across either network. */
import { ForbiddenError, ConflictError } from "@eduai/types";
import { prisma } from "../config/database.js";

/** Derive the fence only from Core session validation and the activity's owning course, never from client JSON. */
export function tutorPreviewWriter(user, courseId) {
  if (!user.isTestStudent) return null;
  if (!user.preview?.leaseId || !courseId || user.preview.courseId !== courseId)
    throw new ForbiddenError("Student preview ended");
  return { leaseId: user.preview.leaseId, courseId, testUserId: user.id };
}

async function lockLearner(tx, identity) {
  // Serializes even the first write, when no receipt row exists to lock yet.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`preview-learner:${identity.testUserId}`}))`;
  const receipt = await tx.previewWriteFence.findUnique({ where: { leaseId: identity.leaseId } });
  if (
    receipt &&
    (receipt.testUserId !== identity.testUserId || receipt.courseId !== identity.courseId)
  )
    throw new ConflictError("Preview identity mismatch");
  return receipt;
}

async function hasLearnerData(tx, userId) {
  const where = { userId };
  const counts = await Promise.all([
    tx.submission.count({ where }),
    tx.activityFeedback.count({ where }),
    tx.activityStudentMetric.count({ where }),
    tx.aiInteractionTrace.count({ where }),
    tx.aiChatSession.count({ where }),
  ]);
  return counts.some((count) => count > 0);
}

async function requireEmptySlot(tx, identity) {
  if (
    (await tx.previewWriteFence.findFirst({
      where: { testUserId: identity.testUserId, closed: false },
    })) ||
    (await hasLearnerData(tx, identity.testUserId))
  ) {
    // Do not adopt (or erase) somebody else's records merely because a cleanup request names that user.
    throw new ConflictError("Preview learner not clean");
  }
}

/** Commit a synthetic learner write only while the session that initiated it still owns the slot. */
export function withTutorPreviewWrite(identity, write) {
  return prisma.$transaction(async (tx) => {
    const receipt = await lockLearner(tx, identity);
    if (receipt?.closed) throw new ForbiddenError("Student preview ended");
    if (!receipt) {
      await requireEmptySlot(tx, identity);
      await tx.previewWriteFence.create({ data: identity });
    }
    return write(tx);
  });
}

/** Called only by the service-authenticated cleanup endpoint. Receipt, wipe and tombstone commit atomically. */
export async function purgeTutorPreview(identity) {
  await prisma.$transaction(async (tx) => {
    const receipt = await lockLearner(tx, identity);
    if (receipt?.closed) return; // Old retry: a newer preview may already own this same learner.
    if (!receipt) {
      await requireEmptySlot(tx, identity);
      await tx.previewWriteFence.create({ data: { ...identity, closed: true } });
      return;
    }
    const where = { userId: identity.testUserId };
    await tx.aiInteractionTrace.deleteMany({ where });
    await tx.aiChatSession.deleteMany({ where });
    await tx.activityFeedback.deleteMany({ where });
    await tx.activityStudentMetric.deleteMany({ where });
    await tx.submission.deleteMany({ where });
    await tx.previewWriteFence.update({
      where: { leaseId: identity.leaseId },
      data: { closed: true },
    });
  });
  return identity;
}
