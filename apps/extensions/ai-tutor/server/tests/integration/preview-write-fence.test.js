/** A slow answer must not reappear after another instructor acquires the same learner. */
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.js";
import { prisma, seedMinimalCourse } from "../helpers.js";
import { purgeTutorPreview } from "../../src/services/previewWriteFence.js";
import { createSubmissionWithNextAttempt } from "../../src/services/submissionAttempts.js";

it("erases the first lease, ignores duplicate cleanup and rejects writes after exit even on first use", async () => {
  const testUserId = randomUUID();
  const a = { leaseId: randomUUID(), testUserId, courseId: randomUUID() };
  const b = { ...a, leaseId: randomUUID() };
  const untouched = { ...a, leaseId: randomUUID() };
  const { course, lesson, topic } = await seedMinimalCourse(null, { coreOfferingId: a.courseId });
  const activity = await prisma.activity.create({
    data: { lessonId: lesson.id, mainTopicId: topic.id, instructionsMd: "Preview", config: {} },
  });
  const write = (lease, response) =>
    createSubmissionWithNextAttempt(
      { activityId: activity.id, userId: testUserId, response, isCorrect: true },
      lease,
    );
  try {
    await purgeTutorPreview(untouched);
    await expect(write(untouched, "late first answer")).rejects.toThrow();
    await write(a, "first answer");
    await expect(write(b, "too early")).rejects.toThrow();
    const app = await createApp();
    const path = `/api/internal/student-preview/${a.leaseId}`;
    vi.stubEnv("EDUAI_API_KEY", "test-fence-service");
    await request(app).delete(path).send(a).expect(401);
    await request(app).delete(path).set("Authorization", "Bearer wrong").send(a).expect(403);
    expect(await prisma.submission.count({ where: { userId: testUserId } })).toBe(1);
    const cleaned = await request(app)
      .delete(path)
      .set("Authorization", "Bearer test-fence-service")
      .send(a)
      .expect(200);
    expect(cleaned.body).toEqual(a);
    await write(b, "second answer");
    await expect(write(a, "delayed first answer")).rejects.toThrow();
    await purgeTutorPreview(a);
    expect(
      await prisma.submission.findMany({
        where: { userId: testUserId },
        select: { response: true },
      }),
    ).toEqual([{ response: "second answer" }]);
  } finally {
    vi.unstubAllEnvs();
    await prisma.submission.deleteMany({ where: { userId: testUserId } });
    await prisma.previewWriteFence.deleteMany({ where: { testUserId } });
    // The main-topic FK is RESTRICT; remove the activity before its course cascades to topics.
    await prisma.activity.delete({ where: { id: activity.id } });
    await prisma.courseOffering.delete({ where: { id: course.id } });
  }
});
