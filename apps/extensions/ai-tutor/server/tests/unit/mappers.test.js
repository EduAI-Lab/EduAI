import { describe, it, expect } from "vitest";
import {
  toPublicUser,
  mapAdminUser,
  mapCoreAdminUser,
  mapCourseOffering,
  mapCourseOfferingAfterPublishWrite,
  mapModule,
  mapLesson,
  mapActivity,
  parseFigureDataUrl,
  mapProgressData,
} from "../../src/utils/mappers.js";

// ---------------------------------------------------------------------------
// toPublicUser
// ---------------------------------------------------------------------------
describe("toPublicUser", () => {
  it("exposes only the Core-issued learner notice, never the lease or parent identity", () => {
    const notice = { courseId: "course", courseName: "Algebra", expiresAt: "2030-01-01T00:00:00Z" };
    const preview = { ...notice, leaseId: "lease", instructorUserId: "staff" };
    expect(toPublicUser({ isTestStudent: true, preview }).preview).toEqual(notice);
    expect(toPublicUser({ preview })).not.toHaveProperty("preview");
  });
  it("strips the password field from a user object", () => {
    const user = { id: 1, name: "Alice", email: "a@b.com", password: "secret", role: "STUDENT" };
    const result = toPublicUser(user);
    expect(result).toEqual({ id: 1, name: "Alice", email: "a@b.com", role: "STUDENT" });
    expect(result).not.toHaveProperty("password");
  });

  it("returns null when given null", () => {
    expect(toPublicUser(null)).toBeNull();
  });

  it("returns null when given undefined", () => {
    expect(toPublicUser(undefined)).toBeNull();
  });

  it("returns null for other falsy values (0, empty string)", () => {
    expect(toPublicUser(0)).toBeNull();
    expect(toPublicUser("")).toBeNull();
  });

  it("preserves extra fields beyond the core set", () => {
    const user = { id: 2, password: "pw", customField: "keep" };
    const result = toPublicUser(user);
    expect(result).toEqual({ id: 2, customField: "keep" });
  });
});

// ---------------------------------------------------------------------------
// mapAdminUser
// ---------------------------------------------------------------------------
describe("mapAdminUser", () => {
  it("returns only id, name, email, role, and createdAt", () => {
    const now = new Date();
    const user = {
      id: 5,
      name: "Bob",
      email: "bob@example.com",
      role: "INSTRUCTOR",
      createdAt: now,
      password: "hashed",
      extraField: "should be dropped",
    };
    expect(mapAdminUser(user)).toEqual({
      id: 5,
      name: "Bob",
      email: "bob@example.com",
      role: "INSTRUCTOR",
      createdAt: now,
    });
  });

  it("does not include password or unknown fields", () => {
    const result = mapAdminUser({
      id: 1,
      name: "X",
      email: "x",
      role: "STUDENT",
      createdAt: null,
      password: "pw",
    });
    expect(result).not.toHaveProperty("password");
  });
});

// ---------------------------------------------------------------------------
// mapCoreAdminUser
// ---------------------------------------------------------------------------
describe("mapCoreAdminUser", () => {
  it("maps Core user rows to the admin list DTO", () => {
    expect(
      mapCoreAdminUser({
        id: "cuid-1",
        name: "Ada Lovelace",
        email: "ada@eduai.local",
        role: "STUDENT",
        createdAt: "2026-03-10T08:00:00.000Z",
        isActive: true,
        _count: { enrolledCourses: 2 },
      }),
    ).toEqual({
      id: "cuid-1",
      name: "Ada Lovelace",
      email: "ada@eduai.local",
      role: "STUDENT",
      createdAt: "2026-03-10T08:00:00.000Z",
    });
  });
});

// ---------------------------------------------------------------------------
// mapCourseOffering
// ---------------------------------------------------------------------------
describe("mapCourseOffering", () => {
  // #1072 step 4: CourseOffering is a pure anchor — `id`, `coreOfferingId`,
  // timestamps only. No local fallback columns exist anymore.
  const anchorOffering = {
    id: 1,
    coreOfferingId: null,
  };

  it("degrades every Core-owned field to null/false when no Core course resolves", () => {
    const offering = { id: 10, coreOfferingId: null };
    expect(mapCourseOffering(offering)).toEqual({
      id: 10,
      coreOfferingId: null,
      title: null,
      code: null,
      description: null,
      department: null,
      isPublished: false,
      startDate: null,
      endDate: null,
      term: null,
      year: null,
      aiInstructions: null,
    });
  });

  it("sources title/description/department/dates/isPublished/term/year/aiInstructions from the resolved Core course (#1072 step 2/4)", () => {
    const offering = { id: 5, coreOfferingId: "core-5" };
    const coreCourse = {
      id: "core-5",
      code: "COSC 101",
      name: "Fresh Title",
      description: "Fresh description",
      department: "COSC",
      isPublished: true,
      startDate: "2026-01-05",
      endDate: "2026-04-15",
      term: "W1",
      year: 2026,
      aiInstructions: "Be encouraging.",
    };
    const result = mapCourseOffering(offering, coreCourse);
    expect(result).toMatchObject({
      id: 5,
      coreOfferingId: "core-5",
      title: "Fresh Title",
      code: "COSC 101",
      description: "Fresh description",
      department: "COSC",
      isPublished: true,
      startDate: "2026-01-05",
      endDate: "2026-04-15",
      term: "W1",
      year: 2026,
      aiInstructions: "Be encouraging.",
    });
  });

  it("reports Core isPublished=false when the Core course resolves", () => {
    const offering = { ...anchorOffering, coreOfferingId: "core-1" };
    const result = mapCourseOffering(offering, { id: "core-1", isPublished: false });
    expect(result.isPublished).toBe(false);
  });

  it("reports Core isPublished=true when the Core course resolves", () => {
    const offering = { ...anchorOffering, coreOfferingId: "core-1" };
    const result = mapCourseOffering(offering, { id: "core-1", isPublished: true });
    expect(result.isPublished).toBe(true);
  });

  it("fails closed to false when the Core course omits isPublished", () => {
    const offering = { ...anchorOffering, coreOfferingId: "core-1" };
    const result = mapCourseOffering(offering, { id: "core-1" });
    expect(result.isPublished).toBe(false);
  });

  it("never emits externalId/externalSource/externalMetadata — consolidated into coreOfferingId (#1072 step 3)", () => {
    const result = mapCourseOffering(anchorOffering);
    expect(result).not.toHaveProperty("externalId");
    expect(result).not.toHaveProperty("externalSource");
    expect(result).not.toHaveProperty("externalMetadata");
  });

  it("defaults coreOfferingId, code, term, year, aiInstructions to null with no Core course", () => {
    const result = mapCourseOffering(anchorOffering);
    expect(result.coreOfferingId).toBeNull();
    expect(result.code).toBeNull();
    expect(result.term).toBeNull();
    expect(result.year).toBeNull();
    expect(result.aiInstructions).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// mapCourseOfferingAfterPublishWrite (#225 SEAM-04)
// ---------------------------------------------------------------------------
describe("mapCourseOfferingAfterPublishWrite", () => {
  const offering = { id: 5, coreOfferingId: "core-5" };

  it("reports the known-good write result when the re-read fails (coreUnavailable) instead of degrading to false", () => {
    const result = mapCourseOfferingAfterPublishWrite(
      offering,
      { course: null, coreUnavailable: true },
      true,
    );
    expect(result.isPublished).toBe(true);
    expect(result.corePublishStale).toBe(true);
  });

  it("reports the known-good unpublished write result on a failed re-read", () => {
    const result = mapCourseOfferingAfterPublishWrite(
      offering,
      { course: null, coreUnavailable: true },
      false,
    );
    expect(result.isPublished).toBe(false);
    expect(result.corePublishStale).toBe(true);
  });

  it("trusts a successful re-read over the known write result (Core state may have moved again)", () => {
    const result = mapCourseOfferingAfterPublishWrite(
      offering,
      { course: { id: "core-5", isPublished: false }, coreUnavailable: false },
      true,
    );
    expect(result.isPublished).toBe(false);
    expect(result.corePublishStale).toBeUndefined();
  });

  it("does not set corePublishStale on a successful re-read", () => {
    const result = mapCourseOfferingAfterPublishWrite(
      offering,
      { course: { id: "core-5", isPublished: true }, coreUnavailable: false },
      true,
    );
    expect(result.corePublishStale).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// mapModule
// ---------------------------------------------------------------------------
describe("mapModule", () => {
  it("maps all 6 fields", () => {
    const mod = {
      id: 3,
      title: "Mod1",
      description: "First",
      position: 1,
      isPublished: true,
      courseOfferingId: 10,
    };
    expect(mapModule(mod)).toEqual(mod);
  });

  it("drops extra fields from the input", () => {
    const mod = {
      id: 1,
      title: "t",
      description: "d",
      position: 0,
      isPublished: false,
      courseOfferingId: 5,
      extra: "nope",
    };
    const result = mapModule(mod);
    expect(result).not.toHaveProperty("extra");
    expect(Object.keys(result)).toHaveLength(6);
  });
});

// ---------------------------------------------------------------------------
// mapLesson
// ---------------------------------------------------------------------------
describe("mapLesson", () => {
  it("resolves courseOfferingId from nested module", () => {
    const lesson = {
      id: 1,
      title: "L1",
      contentMd: "md",
      position: 1,
      isPublished: true,
      module: {
        id: 7,
        courseOfferingId: 99,
        courseOffering: { coreOfferingId: "core-99" },
      },
    };
    const result = mapLesson(lesson);
    expect(result.courseOfferingId).toBe(99);
    expect(result.coreOfferingId).toBe("core-99");
    expect(result.moduleId).toBe(7);
  });

  it("resolves courseOfferingId from flat field when module is absent", () => {
    const lesson = {
      id: 2,
      title: "L2",
      contentMd: "",
      position: 2,
      isPublished: false,
      courseOfferingId: 42,
      coreOfferingId: "core-42",
      moduleId: 8,
    };
    const result = mapLesson(lesson);
    expect(result.courseOfferingId).toBe(42);
    expect(result.coreOfferingId).toBe("core-42");
    expect(result.moduleId).toBe(8);
  });

  it("prefers nested module.courseOfferingId over flat courseOfferingId", () => {
    const lesson = {
      id: 3,
      title: "L3",
      contentMd: "",
      position: 0,
      isPublished: true,
      courseOfferingId: 1,
      module: { id: 5, courseOfferingId: 2 },
    };
    expect(mapLesson(lesson).courseOfferingId).toBe(2);
  });

  it("returns undefined for offering ids and moduleId when neither source exists", () => {
    const lesson = { id: 4, title: "L4", contentMd: "", position: 0, isPublished: true };
    const result = mapLesson(lesson);
    expect(result.courseOfferingId).toBeUndefined();
    expect(result.coreOfferingId).toBeUndefined();
    expect(result.moduleId).toBeUndefined();
  });

  it("resolves moduleId from flat field over module.id", () => {
    const lesson = {
      id: 5,
      title: "L5",
      contentMd: "",
      position: 0,
      isPublished: true,
      moduleId: 11,
      module: { id: 22, courseOfferingId: 1 },
    };
    // moduleId ?? module.id => 11 wins
    expect(mapLesson(lesson).moduleId).toBe(11);
  });
});

// ---------------------------------------------------------------------------
// mapActivity
// ---------------------------------------------------------------------------
describe("mapActivity", () => {
  // -- question fallback chain --
  describe("question fallback chain", () => {
    it("uses config.question when present", () => {
      const activity = baseActivity({
        config: { question: "Q?", prompt: "P?", questionType: "MCQ" },
      });
      expect(mapActivity(activity).question).toBe("Q?");
    });

    it("falls back to config.prompt when config.question is missing", () => {
      const activity = baseActivity({ config: { prompt: "P?" } });
      expect(mapActivity(activity).question).toBe("P?");
    });

    it("falls back to instructionsMd when both config.question and config.prompt are missing", () => {
      const activity = baseActivity({ config: {} });
      expect(mapActivity(activity).question).toBe("Default instructions");
    });

    it("handles completely missing config", () => {
      const activity = baseActivity({ config: undefined });
      expect(mapActivity(activity).question).toBe("Default instructions");
    });
  });

  // -- type default --
  it("defaults type to MCQ when config.questionType is absent", () => {
    expect(mapActivity(baseActivity({})).type).toBe("MCQ");
  });

  it("uses config.questionType when provided", () => {
    const activity = baseActivity({ config: { questionType: "SHORT_TEXT" } });
    expect(mapActivity(activity).type).toBe("SHORT_TEXT");
  });

  // -- options normalization --
  describe("options normalization", () => {
    it("wraps a plain array in { choices }", () => {
      const activity = baseActivity({ config: { options: ["A", "B", "C"] } });
      expect(mapActivity(activity).options).toEqual({ choices: ["A", "B", "C"] });
    });

    it("passes through an object with choices array", () => {
      const activity = baseActivity({ config: { options: { choices: ["X", "Y"] } } });
      expect(mapActivity(activity).options).toEqual({ choices: ["X", "Y"] });
    });

    it("returns null when options is null", () => {
      const activity = baseActivity({ config: { options: null } });
      expect(mapActivity(activity).options).toBeNull();
    });

    it("returns null when options key is absent from config", () => {
      const activity = baseActivity({ config: {} });
      expect(mapActivity(activity).options).toBeNull();
    });

    it("returns null for an object without a choices array", () => {
      const activity = baseActivity({ config: { options: { choices: "not-an-array" } } });
      expect(mapActivity(activity).options).toBeNull();
    });
  });

  // -- hints --
  it("passes through hints when it is an array", () => {
    const activity = baseActivity({ config: { hints: ["h1", "h2"] } });
    expect(mapActivity(activity).hints).toEqual(["h1", "h2"]);
  });

  it("defaults hints to empty array when not an array", () => {
    const activity = baseActivity({ config: { hints: "not-array" } });
    expect(mapActivity(activity).hints).toEqual([]);
  });

  it("links the figure instead of embedding it, and nulls a missing or malformed one", () => {
    const figure = { dataUrl: "data:image/png;base64,AA==", alt: "Chart" };
    const updatedAt = new Date("2026-01-02T03:04:05Z");
    expect(mapActivity(baseActivity({ config: { figure }, updatedAt })).figure).toEqual({
      url: `/api/activities/100/figure?v=${updatedAt.getTime()}`,
      alt: "Chart",
    });
    expect(mapActivity(baseActivity({ config: { figure: { alt: "x" } } })).figure).toBeNull();
    expect(mapActivity(baseActivity({})).figure).toBeNull();
  });

  it("decodes stored figure data URLs and rejects anything else", () => {
    expect(parseFigureDataUrl("data:image/png;base64,AAEC")).toEqual({
      mimeType: "image/png",
      bytes: Buffer.from([0, 1, 2]),
    });
    expect(parseFigureDataUrl("data:image/svg+xml;base64,PHN2Zz4=")).toBeNull();
    expect(parseFigureDataUrl(undefined)).toBeNull();
  });

  it("defaults hints to empty array when config missing", () => {
    expect(mapActivity(baseActivity({})).hints).toEqual([]);
  });

  // -- mainTopic / secondaryTopics --
  it("maps mainTopic to {id, name} when present", () => {
    const activity = baseActivity({ mainTopic: { id: 1, name: "Algebra", extra: "drop" } });
    expect(mapActivity(activity).mainTopic).toEqual({ id: 1, name: "Algebra" });
  });

  it("returns null for mainTopic when absent", () => {
    expect(mapActivity(baseActivity({})).mainTopic).toBeNull();
  });

  it("maps secondaryTopics from relation objects", () => {
    const activity = baseActivity({
      secondaryTopics: [{ topic: { id: 2, name: "Geometry" } }, { topic: { id: 3, name: "Trig" } }],
    });
    expect(mapActivity(activity).secondaryTopics).toEqual([
      { id: 2, name: "Geometry" },
      { id: 3, name: "Trig" },
    ]);
  });

  it("filters out null relation entries in secondaryTopics", () => {
    const activity = baseActivity({
      secondaryTopics: [{ topic: { id: 2, name: "Geo" } }, { topic: null }, null],
    });
    const result = mapActivity(activity).secondaryTopics;
    expect(result).toEqual([{ id: 2, name: "Geo" }]);
  });

  it("defaults secondaryTopics to empty array when not an array", () => {
    const activity = baseActivity({ secondaryTopics: "bad" });
    expect(mapActivity(activity).secondaryTopics).toEqual([]);
  });

  // -- feature flag defaults --
  it("defaults enableTeachMode and enableGuideMode to true, enableCustomMode to false", () => {
    const result = mapActivity(baseActivity({}));
    expect(result.enableTeachMode).toBe(true);
    expect(result.enableGuideMode).toBe(true);
    expect(result.enableCustomMode).toBe(false);
  });

  it("respects explicit feature flag overrides", () => {
    const activity = baseActivity({
      enableTeachMode: false,
      enableGuideMode: false,
      enableCustomMode: true,
    });
    const result = mapActivity(activity);
    expect(result.enableTeachMode).toBe(false);
    expect(result.enableGuideMode).toBe(false);
    expect(result.enableCustomMode).toBe(true);
  });

  // -- customPrompt / customPromptTitle type guard --
  it("passes through customPrompt and customPromptTitle when they are strings", () => {
    const activity = baseActivity({ customPrompt: "Do X", customPromptTitle: "Custom" });
    const result = mapActivity(activity);
    expect(result.customPrompt).toBe("Do X");
    expect(result.customPromptTitle).toBe("Custom");
  });

  it("returns null for customPrompt and customPromptTitle when they are not strings", () => {
    const activity = baseActivity({ customPrompt: 123, customPromptTitle: true });
    const result = mapActivity(activity);
    expect(result.customPrompt).toBeNull();
    expect(result.customPromptTitle).toBeNull();
  });

  // -- promptTemplate --
  it("maps promptTemplate to {id, name} when present", () => {
    const activity = baseActivity({ promptTemplate: { id: 7, name: "Socratic", slug: "drop" } });
    expect(mapActivity(activity).promptTemplate).toEqual({ id: 7, name: "Socratic" });
  });

  it("returns null for promptTemplate when absent", () => {
    expect(mapActivity(baseActivity({})).promptTemplate).toBeNull();
  });

  // -- answer --
  it("omits config.answer by default, including when a student role is supplied", () => {
    const activity = baseActivity({ config: { answer: "42" } });
    expect(mapActivity(activity)).not.toHaveProperty("answer");
    expect(mapActivity(activity, { role: "STUDENT" })).not.toHaveProperty("answer");
  });

  it("includes config.answer only for an explicit authoring view", () => {
    expect(
      mapActivity(baseActivity({ config: { answer: "42" } }), { includeAnswer: true }).answer,
    ).toBe("42");
    expect(mapActivity(baseActivity({ config: {} }), { includeAnswer: true }).answer).toBeNull();
  });

  // -- lastSubmission (#2030) --
  describe("lastSubmission", () => {
    it("is undefined for staff views that don't inject it", () => {
      expect(mapActivity(baseActivity({}), { includeAnswer: true }).lastSubmission).toBeUndefined();
    });

    it("is null for a student who hasn't answered", () => {
      expect(mapActivity(baseActivity({ lastSubmission: null })).lastSubmission).toBeNull();
    });

    it("maps the stored response and current grade, dropping internal fields", () => {
      const createdAt = new Date("2026-10-01T00:00:00Z");
      const mapped = mapActivity(
        baseActivity({
          lastSubmission: {
            activityId: 100,
            attemptNumber: 3,
            userId: "s1",
            response: { answerText: null, answerOption: 2 },
            isCorrect: false,
            score: 0,
            aiFeedback: { message: "Not quite." },
            createdAt,
          },
        }),
      );
      expect(mapped.lastSubmission).toStrictEqual({
        answer: { answerText: null, answerOption: 2 },
        isCorrect: false,
        score: 0,
        aiFeedback: { message: "Not quite." },
        createdAt,
      });
    });

    it("keeps an ungraded short answer as isCorrect null", () => {
      const mapped = mapActivity(
        baseActivity({
          lastSubmission: { response: { answerText: "photosynthesis" }, isCorrect: null },
        }),
      );
      expect(mapped.lastSubmission).toMatchObject({
        answer: { answerText: "photosynthesis", answerOption: null },
        isCorrect: null,
        score: null,
        aiFeedback: null,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// mapProgressData
// ---------------------------------------------------------------------------
describe("mapProgressData", () => {
  it("returns zeroes for null input", () => {
    expect(mapProgressData(null)).toEqual({ completed: 0, total: 0, percentage: 0 });
  });

  it("returns zeroes for undefined input", () => {
    expect(mapProgressData(undefined)).toEqual({ completed: 0, total: 0, percentage: 0 });
  });

  it("passes through valid progress data", () => {
    const data = { completed: 5, total: 10, percentage: 50 };
    expect(mapProgressData(data)).toEqual(data);
  });

  it("defaults individual missing fields to 0", () => {
    expect(mapProgressData({})).toEqual({ completed: 0, total: 0, percentage: 0 });
    expect(mapProgressData({ completed: 3 })).toEqual({ completed: 3, total: 0, percentage: 0 });
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal activity object, merging any overrides. */
function baseActivity(overrides) {
  return {
    id: 100,
    title: "Test Activity",
    instructionsMd: "Default instructions",
    position: 1,
    promptTemplateId: null,
    promptTemplate: null,
    config: {},
    mainTopic: null,
    secondaryTopics: [],
    enableTeachMode: undefined,
    enableGuideMode: undefined,
    enableCustomMode: undefined,
    customPrompt: undefined,
    customPromptTitle: undefined,
    completionStatus: undefined,
    ...overrides,
  };
}
