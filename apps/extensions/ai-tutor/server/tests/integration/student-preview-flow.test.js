/** Exercise the ordinary Tutor HTTP routes and real DB; Core identity, enrollment and inference are test doubles. */
import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { makeAdmin, makeStudent, prisma, seedMinimalCourse, truncateAll } from "../helpers.js";
import { generateTeachResponse } from "../../src/services/aiGuidance.js";

vi.mock("../../src/services/eduaiClient.js", async (original) => ({
  ...(await original()),
  fetchCoreCourseSafe: async (id) => ({ id, isPublished: true }),
  getEduAiCourseEnrollmentServiceKey: async () => ({ role: "STUDENT", isActive: true }),
  listCourseTestableQuestions: async () => [],
  listEduAiCoursesServiceKey: async () => [],
  listEduAiCourseEnrollmentsServiceKey: async () => [],
  listCoreAdminUsers: async () => ({ data: [] }),
}));
vi.mock("../../src/services/aiGuidance.js", async (original) => ({
  ...(await original()),
  generateTeachResponse: vi.fn(async () => ({
    message: "Try the first choice.",
    trace: { finalOutcome: "safe_fallback" },
  })),
}));
vi.mock("../../src/services/aiModelPolicy.js", async (original) => ({
  ...(await original()),
  resolveSupervisorSettings: async () => ({ dualLoopEnabled: false }),
  resolveTutorModelSelection: async () => "test/model",
  getAiModelPolicyState: async () => ({ policy: {}, availableModels: [] }),
}));

afterEach(() => vi.unstubAllEnvs());

it("keeps preview answers, feedback and chat usable but out of staff views, then erases only that learner on retry", async () => {
  await truncateAll();
  const { course, lesson, topic } = await seedMinimalCourse();
  const activity = await prisma.activity.create({
    data: {
      lessonId: lesson.id,
      mainTopicId: topic.id,
      instructionsMd: "Choose A",
      enableTeachMode: true,
      config: { questionType: "MCQ", question: "A or B?", options: ["A", "B"], answer: 0 },
    },
  });
  const preview = {
    leaseId: randomUUID(),
    courseId: course.coreOfferingId,
    courseName: "Practice",
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const synthetic = makeStudent({ isTestStudent: true, preview });
  const real = makeStudent();
  const admin = request(await createApp({ mockUser: makeAdmin() }));
  const path = `/api/activities/${activity.id}`;
  vi.stubEnv("EDUAI_API_KEY", "test-preview-flow");
  try {
    // Run the real learner second: recomputing analytics while preview feedback exists must still exclude it.
    for (const user of [synthetic, real]) {
      const client = request
        .agent(await createApp({ mockUser: user }))
        .set("Origin", "http://localhost:3001")
        .set("Cookie", "test=learner");
      if (user.isTestStudent) {
        await client
          .post(`${path}/teach`)
          .send({ message: "Help", knowledgeLevel: "beginner", apiKeys: { google: "fixture" } })
          .expect(403);
        expect(generateTeachResponse).not.toHaveBeenCalled();
      }
      await client
        .post(`/api/questions/${activity.id}/answer`)
        .send({ answerOption: 0 })
        .expect(200);
      await client
        .post(`${path}/feedback`)
        .send({ rating: user === real ? 5 : 1, note: "Practice" })
        .expect(201);
      const reply = await client
        .post(`${path}/teach`)
        .send({ message: "Help", knowledgeLevel: "beginner" })
        .expect(200);
      expect(reply.body.message).toEqual("Try the first choice.");
      expect(generateTeachResponse).toHaveBeenCalledWith(
        expect.objectContaining({ cookie: "test=learner", courseId: course.coreOfferingId }),
      );
      expect((await client.get(`${path}/chat-sessions`).expect(200)).body).toMatchObject([
        { chatId: reply.body.chatId },
      ]);
      expect((await client.get("/api/me/submissions").expect(200)).body).toMatchObject([
        { userId: user.id },
      ]);
    }
    for (const prefix of [path, `/api/courses/${course.id}`]) {
      for (const collection of ["submissions", "feedback"]) {
        expect(
          (await admin.get(`${prefix}/${collection}`).expect(200)).body.map((row) => row.userId),
        ).toEqual([real.id]);
      }
    }
    const dashboard = (await admin.get("/api/admin/dashboard").expect(200)).body;
    expect(dashboard).toMatchObject({
      tutoring: { sessions: 1, sessionsThisWeek: 1, learnersThisWeek: 1 },
      submissions: { total: 1 },
      ratings: { count: 1, average: 5 },
    });
    expect(dashboard.weeklySessions.reduce((sum, row) => sum + row.count, 0)).toBe(1);
    expect(dashboard.attention.find((item) => item.id === "failed-replies").count).toBe(1);
    expect(
      (await admin.get("/api/admin/ai-traces").expect(200)).body.map((row) => row.user.id),
    ).toEqual([real.id]);
    expect(
      await prisma.activityAnalytics.findUnique({ where: { activityId: activity.id } }),
    ).toMatchObject({ feedbackCount: 1, averageRating: 5 });
    const service = request(await createApp());
    const wipe = (testUserId) =>
      service
        .delete(`/api/internal/student-preview/${preview.leaseId}`)
        .set("Authorization", "Bearer test-preview-flow")
        .send({ courseId: preview.courseId, testUserId });
    // A bad receipt identity cannot erase a real learner. Retry the exact Core request twice.
    await wipe(real.id).expect(409);
    // Fail after all deletes but before commit. No receipt or partial wipe may survive.
    const transaction = prisma.$transaction.bind(prisma);
    const fault = vi.spyOn(prisma, "$transaction").mockImplementationOnce((work) =>
      transaction(async (tx) => {
        await work(tx);
        throw new Error("simulated commit failure");
      }),
    );
    try {
      await wipe(synthetic.id).expect(503);
      expect(await prisma.submission.count({ where: { userId: synthetic.id } })).toBe(1);
      expect(
        await prisma.previewWriteFence.findUnique({ where: { leaseId: preview.leaseId } }),
      ).toMatchObject({ closed: false });
    } finally {
      fault.mockRestore();
    }
    for (let retry = 0; retry < 2; retry++) {
      expect((await wipe(synthetic.id).expect(200)).body).toEqual({
        leaseId: preview.leaseId,
        courseId: preview.courseId,
        testUserId: synthetic.id,
      });
    }
    for (const table of [
      prisma.submission,
      prisma.activityFeedback,
      prisma.aiInteractionTrace,
      prisma.aiChatSession,
      prisma.activityStudentMetric,
    ]) {
      expect(await table.count({ where: { userId: synthetic.id } })).toBe(0);
      expect(await table.count({ where: { userId: real.id } })).toBe(1);
    }
  } finally {
    await prisma.previewWriteFence.deleteMany({ where: { testUserId: synthetic.id } });
    await truncateAll();
  }
});
