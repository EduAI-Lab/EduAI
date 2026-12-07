import { beforeEach, describe, expect, it, vi } from "vitest";

const lessonFindUnique = vi.fn();
const activityFindUnique = vi.fn();
const activityFindFirst = vi.fn();
const activityCreate = vi.fn();
const activityUpdate = vi.fn();
const topicFindUnique = vi.fn();
const topicFindMany = vi.fn();
const promptFindUnique = vi.fn();
const authorizeLiveCoursePrincipal = vi.fn();

vi.mock("../../src/config/database.js", () => ({
  prisma: {
    lesson: { findUnique: lessonFindUnique },
    activity: {
      findUnique: activityFindUnique,
      findFirst: activityFindFirst,
      create: activityCreate,
      update: activityUpdate,
    },
    topic: { findUnique: topicFindUnique, findMany: topicFindMany },
    promptTemplate: { findUnique: promptFindUnique },
  },
}));

vi.mock("../../src/services/liveCoursePrincipal.js", () => ({
  authorizeLiveCoursePrincipal: (...args) => authorizeLiveCoursePrincipal(...args),
  isAllowedLiveCourseStaffPrincipal: (principal) =>
    principal?.state === "allowed" &&
    ["ADMIN", "UNIT_ADMIN", "INSTRUCTOR"].includes(principal.kind),
  LIVE_COURSE_AUTH_UNAVAILABLE_CODE: "COURSE_AUTH_UNAVAILABLE",
  LIVE_COURSE_AUTH_UNAVAILABLE_MESSAGE: "Course authorization unavailable",
}));

const {
  ActivityMutationError,
  activityWarnings,
  createActivityForLesson,
  updateActivityForEditor,
} = await import("../../src/services/activityManagement.js");
const { CreateActivitySchema, UpdateActivitySchema } =
  await import("../../../shared/schemas/activity.js");

const user = { id: "instructor-1", role: "INSTRUCTOR" };

function lessonFixture() {
  return {
    id: 10,
    module: {
      courseOffering: {
        id: 20,
        instructors: [{ userId: user.id }],
      },
    },
  };
}

function activityFixture() {
  return {
    id: 30,
    mainTopicId: "topic-main",
    enableTeachMode: true,
    enableGuideMode: false,
    enableCustomMode: false,
    config: { question: "Old question", untouched: "preserved" },
    lesson: {
      module: {
        courseOfferingId: 20,
        courseOffering: {
          id: 20,
          instructors: [{ userId: user.id }],
        },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  authorizeLiveCoursePrincipal.mockResolvedValue({
    state: "allowed",
    kind: "INSTRUCTOR",
    role: "INSTRUCTOR",
  });
  topicFindMany.mockResolvedValue([]);
  promptFindUnique.mockResolvedValue({ id: 7 });
  activityFindFirst.mockResolvedValue({ position: 2 });
  activityCreate.mockResolvedValue({ id: 31 });
  activityUpdate.mockResolvedValue({ id: 30 });
});

describe("activity authoring service boundaries", () => {
  it("authorizes a live instructor when the local mirror is absent", async () => {
    lessonFindUnique.mockResolvedValue({
      ...lessonFixture(),
      module: { ...lessonFixture().module, courseOffering: { id: 20, instructors: [] } },
    });
    topicFindUnique.mockResolvedValue({ id: "topic-main", courseOfferingId: 20 });
    topicFindMany.mockResolvedValue([]);

    await createActivityForLesson({
      lessonId: 10,
      user,
      payload: {
        question: "Question",
        mainTopicId: "topic-main",
        secondaryTopicIds: [],
        enableTeachMode: true,
        enableGuideMode: false,
        enableCustomMode: false,
      },
    });

    expect(authorizeLiveCoursePrincipal).toHaveBeenCalledWith(
      expect.objectContaining({ id: 20, instructors: [] }),
      user,
    );
    expect(activityCreate).toHaveBeenCalled();
  });

  it("fails closed on live Core authorization outage before writing", async () => {
    authorizeLiveCoursePrincipal.mockResolvedValue({
      state: "unavailable",
      kind: null,
      role: null,
    });
    lessonFindUnique.mockResolvedValue(lessonFixture());

    await expect(
      createActivityForLesson({
        lessonId: 10,
        user,
        payload: {
          question: "Question",
          mainTopicId: "topic-main",
          secondaryTopicIds: [],
          enableTeachMode: true,
          enableGuideMode: false,
          enableCustomMode: false,
        },
      }),
    ).rejects.toMatchObject({ status: 503, code: "COURSE_AUTH_UNAVAILABLE" });
    expect(activityCreate).not.toHaveBeenCalled();
  });

  it("rejects cross-course secondary topics before writing an activity", async () => {
    lessonFindUnique.mockResolvedValue(lessonFixture());
    topicFindUnique.mockResolvedValue({ id: "topic-main", courseOfferingId: 20 });
    topicFindMany.mockResolvedValue([{ id: "topic-other", courseOfferingId: 99 }]);

    await expect(
      createActivityForLesson({
        lessonId: 10,
        user,
        payload: {
          question: "Question",
          mainTopicId: "topic-main",
          secondaryTopicIds: ["topic-other"],
          enableTeachMode: true,
          enableGuideMode: false,
          enableCustomMode: false,
        },
      }),
    ).rejects.toMatchObject({
      name: "ActivityMutationError",
      status: 400,
      message: "secondaryTopicIds must belong to the lesson course",
    });
    expect(activityCreate).not.toHaveBeenCalled();
  });

  it("moves config/topic/mode decisions into one authorized update operation", async () => {
    activityFindUnique.mockResolvedValue(activityFixture());
    topicFindUnique.mockResolvedValue({ id: "topic-new", courseOfferingId: 20 });
    topicFindMany.mockResolvedValue([{ id: "topic-secondary", courseOfferingId: 20 }]);

    await updateActivityForEditor({
      activityId: 30,
      user,
      payload: {
        question: "New question",
        mainTopicId: "topic-new",
        secondaryTopicIds: ["topic-secondary"],
        enableGuideMode: true,
      },
    });

    expect(activityUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 30 },
        data: expect.objectContaining({
          config: { question: "New question", untouched: "preserved" },
          mainTopicId: "topic-new",
          enableGuideMode: true,
          secondaryTopics: {
            deleteMany: {},
            create: [{ topic: { connect: { id: "topic-secondary" } } }],
          },
        }),
      }),
    );
  });

  it("keeps authorization failures as stable mutation errors", async () => {
    activityFindUnique.mockResolvedValue({
      ...activityFixture(),
      lesson: {
        ...activityFixture().lesson,
        module: {
          ...activityFixture().lesson.module,
          courseOffering: { id: 20, instructors: [{ userId: "other" }] },
        },
      },
    });
    authorizeLiveCoursePrincipal.mockResolvedValue({ state: "denied", kind: null, role: null });

    await expect(
      updateActivityForEditor({
        activityId: 30,
        user,
        payload: { title: "Nope" },
      }),
    ).rejects.toBeInstanceOf(ActivityMutationError);
    await expect(
      updateActivityForEditor({
        activityId: 30,
        user,
        payload: { title: "Nope" },
      }),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe("question figures (#2295)", () => {
  const figure = { dataUrl: "data:image/png;base64,iVBORw0KGgo=", alt: "Flowchart of the if/else" };

  it("stores an attached figure in the activity config on create", async () => {
    lessonFindUnique.mockResolvedValue(lessonFixture());
    topicFindUnique.mockResolvedValue({ id: "topic-main", courseOfferingId: 20 });

    await createActivityForLesson({
      lessonId: 10,
      user,
      payload: {
        question: "What does Figure 2.1 print?",
        mainTopicId: "topic-main",
        secondaryTopicIds: [],
        enableTeachMode: true,
        enableGuideMode: false,
        figure,
      },
    });

    expect(activityCreate.mock.calls[0][0].data.config.figure).toEqual(figure);
  });

  it("replaces and removes the figure on update without touching other config", async () => {
    activityFindUnique.mockResolvedValue(activityFixture());
    await updateActivityForEditor({ activityId: 30, user, payload: { figure } });
    expect(activityUpdate.mock.calls[0][0].data.config).toEqual({
      question: "Old question",
      untouched: "preserved",
      figure,
    });

    activityFindUnique.mockResolvedValue({
      ...activityFixture(),
      config: { question: "Old question", figure },
    });
    await updateActivityForEditor({ activityId: 30, user, payload: { figure: null } });
    expect(activityUpdate.mock.calls[1][0].data.config).toEqual({ question: "Old question" });
  });

  it("updates alt text alone without dropping the stored image", async () => {
    activityFindUnique.mockResolvedValue({
      ...activityFixture(),
      config: { question: "Old question", figure },
    });
    await updateActivityForEditor({ activityId: 30, user, payload: { figure: { alt: "New" } } });
    expect(activityUpdate.mock.calls[0][0].data.config.figure).toEqual({
      dataUrl: figure.dataUrl,
      alt: "New",
    });

    activityFindUnique.mockResolvedValue(activityFixture());
    await expect(
      updateActivityForEditor({ activityId: 30, user, payload: { figure: { alt: "New" } } }),
    ).rejects.toThrow(/dataUrl is required/);
  });

  it("warns when the question cites a figure that is not attached", () => {
    expect(activityWarnings({ config: { question: "What does Figure 2.1 print?" } })).toEqual([
      expect.objectContaining({ code: "FIGURE_NOT_ATTACHED" }),
    ]);
    expect(
      activityWarnings({ config: { question: "What does Figure 2.1 print?", figure } }),
    ).toEqual([]);
    expect(activityWarnings({ config: { question: "What does x print?" } })).toEqual([]);
  });

  it("accepts raster data URLs, defaults blank alt text, and rejects SVG or oversize images", () => {
    const base = { question: "Q", mainTopicId: "t" };
    expect(CreateActivitySchema.parse({ ...base, figure }).figure).toEqual(figure);
    expect(CreateActivitySchema.parse(base).figure).toBeNull();
    expect(
      UpdateActivitySchema.parse({ figure: { dataUrl: figure.dataUrl, alt: "  " } }).figure.alt,
    ).toBe("Figure for this question");
    expect(
      UpdateActivitySchema.safeParse({
        figure: { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=", alt: "x" },
      }).success,
    ).toBe(false);
    const oversize = `data:image/png;base64,${"A".repeat(3 * 1024 * 1024)}`;
    expect(UpdateActivitySchema.safeParse({ figure: { dataUrl: oversize } }).success).toBe(false);
  });
});
