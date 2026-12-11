/**
 * @file Student lesson player — drives the per-activity flow students see.
 *
 * Route: /student/lesson/:lessonId
 * Auth: STUDENT or TA (real learners), plus ADMIN/UNIT_ADMIN/INSTRUCTOR
 *       previewing the learner experience (#1660) — enforced by clientLoader
 *       via requireClientUser. The backend already authorized staff reads
 *       here (course/module/lesson membership checks); student-only writes
 *       (answer submission, AI tutoring chat) are unchanged and still reject
 *       non-STUDENT callers server-side, so a previewer sees everything but
 *       cannot submit as if they were the enrolled student.
 * Loads: lesson + activities in one parallel wave alongside the role gate;
 *        breadcrumb ancestry loads after paint via GET /lessons/:id/breadcrumb
 *        (#1334) so the lesson body is not blocked on Core/ordinal work.
 * Owns: activity progression (idx), MCQ/SHORT_TEXT submission, per-activity
 *       result state, knowledge-level pre-chat modal, optional
 *       post-submission feedback prompt, and orchestration of StudentAiChat
 *       through a forward-ref handle (sendGuidePrompt).
 * Layout: a resizable split (desktop) gives the AI study buddy equal billing
 *         with the question — it is a flagship feature, not a sidebar. Below
 *         the `useIsMobile` breakpoint the split collapses to a single
 *         stacked column so nothing is squeezed. Exactly one of the two
 *         layouts is mounted at a time (never both), so StudentAiChat is
 *         never double-instantiated.
 * Gotchas:
 *   - Bug-report context is pushed via setBugReportContext on every relevant
 *     state change so submitted reports include {course, module, lesson,
 *     activity}. The teardown effect MUST clear it on unmount, otherwise the
 *     next page would inherit stale hierarchy.
 *   - Knowledge-level modal blocks "Guide me" until the student picks a level
 *     (currentKnowledgeLevel gates the button).
 *   - The chat is keyed by activity.id so it remounts per activity, ensuring
 *     no cross-activity message leakage.
 * Related: components/StudentAiChat, components/lessons/LessonActivityView,
 *          components/StudentActivityFeedbackCard, components/bug-report/useBugReport
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconSparkles } from "@tabler/icons-react";
import { toast } from "sonner";
import { Link } from "react-router";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  HelpHint,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useIsMobile,
} from "@eduai/ui";
import { LessonReading } from "../components/lessons/LessonReading";
import { ModuleHero } from "../components/lessons/ModuleHero";
import { LessonActivityView, LessonQuestionNav } from "../components/lessons/LessonActivityView";
import StudentAiChat, { type StudentAiChatHandle } from "../components/StudentAiChat";
import api, { ApiHttpError } from "../lib/api";
import type {
  Activity,
  ActivityLastSubmission,
  Course,
  EnrollmentRole,
  Lesson,
  ModuleDetail,
} from "../lib/types";
import type { Route } from "./+types/student.lesson";
import { requireClientUser } from "~/lib/client-auth";
import { useLocalUser } from "~/hooks/useLocalUser";
import { StudentPreviewBanner } from "~/components/rbac/StudentPreviewBanner";
import { previewRole as resolvePreviewRole, STUDENT_ROUTE_ROLES } from "~/lib/rbac/permissions";
import { useBugReport } from "~/components/bug-report/useBugReport";
import { useShellBreadcrumbs } from "~/components/layout/ShellBreadcrumbContext";
import { CourseSwitcher } from "~/components/layout/CourseSwitcher";
import { titleName } from "~/lib/course-title";
import { accentForCourse } from "~/lib/course-display";
import { KNOWLEDGE_LEVELS } from "~/lib/knowledge-levels";
import { AI_TUTOR_HELP } from "~/lib/help/help-hints";
import { cn } from "~/lib/utils";
import { RouteErrorState } from "~/components/common/RouteErrorState";

/**
 * Activities the player holds at once (#1207). Comfortably larger than any
 * realistic lesson, so the append path is a correctness backstop rather than
 * something a normal student ever triggers — while still bounding the read.
 */
const PLAYER_ACTIVITY_PAGE_SIZE = 50;

/** Fetch the next page once the student is this close to the loaded end. */
const PLAYER_PREFETCH_MARGIN = 5;

/** Shown when a submit returns isCorrect=null (short answers wait for staff grading). */
const PENDING_REVIEW_MESSAGE = "Submitted. Your instructor will review this answer.";

type StudentFeedbackState = {
  rating: number | null;
  note: string;
  promptShown: boolean;
  promptVisible: boolean;
  submitted: boolean;
  dismissed: boolean;
  saving: boolean;
  error: string | null;
};

type FeedbackApi = typeof api & {
  submitActivityFeedback?: (
    activityId: number,
    payload: { rating: number; note?: string },
  ) => Promise<{ ok?: boolean }>;
};

/** `null` = no answer key, so the submission waits for staff grading (#1982). */
function resultMessage(isCorrect: boolean | null) {
  if (isCorrect === null) return PENDING_REVIEW_MESSAGE;
  return isCorrect ? "Correct!" : "Not quite. Keep going!";
}

/** Fresh per-activity feedback record. Use this rather than a shared module
 * constant so each activity entry is a distinct mutable object. */
function createFeedbackState(): StudentFeedbackState {
  return {
    rating: null,
    note: "",
    promptShown: false,
    promptVisible: false,
    submitted: false,
    dismissed: false,
    saving: false,
    error: null,
  };
}

/**
 * Resolves the lesson and its activities in one wave with the role gate
 * (#1334). Auth and data start concurrently — when AuthProvider already seeded
 * the session, `requireClientUser` is sync; otherwise the role check races the
 * lesson/activity fetches and rejects after if the role is wrong. Breadcrumb
 * ancestry is intentionally NOT awaited here — the component fetches it after
 * paint so header crumbs leave the LCP / lesson-body path.
 */
export async function clientLoader({ params }: Route.ClientLoaderArgs) {
  const lessonId = Number(params.lessonId);
  if (!Number.isFinite(lessonId)) {
    throw new Response("Invalid lesson id", { status: 400 });
  }

  const [, lesson, activitiesPage] = await Promise.all([
    requireClientUser(STUDENT_ROUTE_ROLES),
    api.lessonById(lessonId),
    // #1207: the player index-walks this array, so it needs the rows in order —
    // but not all of them up front. It loads the first page and appends the
    // next as the student approaches the end (see `ensureActivitiesLoaded`),
    // which is correct at any lesson size instead of merely "usually enough".
    api.activitiesForLesson(lessonId, { page: 1, pageSize: PLAYER_ACTIVITY_PAGE_SIZE }),
  ]);

  return {
    course: { coreOfferingId: lesson.coreOfferingId },
    lesson,
    activities: activitiesPage.data,
    activitiesTotal: activitiesPage.total,
  };
}

/**
 * Lesson-player route component. Walks the student through activities one at
 * a time, owns answer submission, integrates the AI chat sidebar, and pushes
 * hierarchical context to the bug-report provider so submitted reports can
 * pinpoint the activity that triggered them.
 */
export default function StudentLessonPlayer({ loaderData }: Route.ComponentProps) {
  const { user } = useLocalUser();
  const previewRole = resolvePreviewRole(user);
  const { setContext: setBugReportContext, clearContext: clearBugReportContext } = useBugReport();
  const isMobile = useIsMobile();
  const { lesson, activities, activitiesTotal } = loaderData;
  const [course, setCourse] = useState<Course | null>(null);
  // The caller's enrollment role for THIS course, resolved by the breadcrumb
  // fetch. Distinct from the global `/api/me` effective role on `user` — a user
  // who is a TA elsewhere is promoted to "TA" globally but may still be a
  // STUDENT here, and answer submission is scoped to this course (#1626).
  const [viewerEnrollmentRole, setViewerEnrollmentRole] = useState<EnrollmentRole | null>(null);
  // Whether the breadcrumb fetch that resolves `viewerEnrollmentRole` has
  // settled — true on both success and a non-fatal failure. Until it does, the
  // per-course learner capabilities (answer submission, the study buddy) fail
  // closed rather than trusting the global role (#1626). `breadcrumbFailed`
  // separates a resolved non-STUDENT role (a real TA) from a failed lookup, so
  // the withheld note can say the right thing.
  const [crumbsReady, setCrumbsReady] = useState(false);
  const [breadcrumbFailed, setBreadcrumbFailed] = useState(false);
  const [nextLessonId, setNextLessonId] = useState<number | null>(null);
  const [module, setModule] = useState<ModuleDetail | null>(null);
  const [orderText, setOrderText] = useState<string | undefined>();
  const accentColor = course ? accentForCourse(course) : undefined;
  const [orderedActivities, setOrderedActivities] = useState<Activity[]>(activities ?? []);
  // Highest activity page appended so far (#1207); the loader supplies page 1.
  const [loadedPage, setLoadedPage] = useState(1);
  const [idx, setIdx] = useState(0);
  const [mcq, setMcq] = useState<number | null>(null);
  const [text, setText] = useState("");
  // Keep in-flight and failed attempts with their question while the student navigates.
  // Successful attempts live on the activity's lastSubmission (#2030, #2315).
  const [attempts, setAttempts] = useState<
    Partial<Record<number, { answer: ActivityLastSubmission["answer"]; error?: string }>>
  >({});
  const [showLastResult, setShowLastResult] = useState(true);
  // A restored answer is read-only until the student chooses to retry (#2030).
  const [answerLocked, setAnswerLocked] = useState(false);
  const [prevActivityId, setPrevActivityId] = useState<number | null>(null);
  const [hintsRevealed, setHintsRevealed] = useState(false);

  // Pre-chat context for AI guidance
  const [showKnowledgeModal, setShowKnowledgeModal] = useState(false);
  const [tempKnowledgeLevel, setTempKnowledgeLevel] = useState("");
  const [knowledgeLevels, setKnowledgeLevels] = useState<Record<number, string>>({});
  const [topicSelection, setTopicSelection] = useState<Record<number, string | number>>({});
  const [feedbackByActivity, setFeedbackByActivity] = useState<
    Record<number, StudentFeedbackState>
  >({});
  const activityScrollRef = useRef<HTMLDivElement>(null);
  const mobileTutorRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<StudentAiChatHandle>(null);

  /**
   * Append the next page of activities as the student approaches the end of
   * what's loaded (#1207).
   *
   * The player walks by index, so the array only has to stay ahead of `idx` —
   * not hold the entire lesson. Prefetching a page ahead of the boundary keeps
   * the "Next" button from ever stalling on a network round trip. Concurrent
   * calls are guarded by a ref because two rapid Next presses can both cross
   * the threshold before the first fetch resolves.
   */
  const loadingMoreRef = useRef(false);
  /**
   * Which lesson the buffer above belongs to. The prev/next lesson links
   * navigate without unmounting this route, so a page fetch can still be in
   * flight when the loader swaps in another lesson's activities — and its
   * response would otherwise append foreign rows onto the new lesson (the
   * id-dedupe below can't catch them, the ids don't collide).
   */
  const lessonIdRef = useRef(lesson.id);

  // React 19 derived-state-during-render pattern: when the loader returns a
  // new activities array (e.g. on navigation back to this route), reset the
  // local mutable copy used for completion-status overlays. This avoids the
  // flash of stale data that a useEffect-based reset would cause.
  const [prevActivities, setPrevActivities] = useState(activities);
  if (activities !== prevActivities) {
    setPrevActivities(activities);
    setOrderedActivities(activities ?? []);
    setLoadedPage(1);
    // The route stays mounted across lessons, so a stale index would land past the new lesson's end.
    setIdx(0);
    // Orphan any in-flight fetch and release its latch, so the new lesson can
    // prefetch immediately instead of waiting on a response it will discard.
    lessonIdRef.current = lesson.id;
    loadingMoreRef.current = false;
    // Reset the per-course capability gate: the new lesson may belong to a
    // different course, so withhold answer submission and the study buddy until
    // this lesson's breadcrumb re-resolves the caller's enrollment role. Done
    // during render — not in the breadcrumb effect, which runs post-paint — so
    // the new lesson never renders a Submit control derived from the previous
    // course's role (#1626).
    setViewerEnrollmentRole(null);
    setCrumbsReady(false);
    setBreadcrumbFailed(false);
  }

  const ensureActivitiesLoaded = async (targetIdx: number) => {
    if (loadingMoreRef.current) return;
    if (orderedActivities.length >= activitiesTotal) return;
    if (targetIdx < orderedActivities.length - PLAYER_PREFETCH_MARGIN) return;

    const lessonId = lesson.id;
    loadingMoreRef.current = true;
    try {
      const nextPage = loadedPage + 1;
      const result = await api.activitiesForLesson(lessonId, {
        page: nextPage,
        pageSize: PLAYER_ACTIVITY_PAGE_SIZE,
      });
      if (lessonIdRef.current !== lessonId) return;
      setOrderedActivities((prev) => {
        // Guard against a double-append if this resolved twice for one page.
        const seen = new Set(prev.map((a) => a.id));
        return [...prev, ...result.data.filter((a) => !seen.has(a.id))];
      });
      setLoadedPage(nextPage);
    } catch (error) {
      if (lessonIdRef.current !== lessonId) return;
      console.error("Failed to load more activities", error);
      toast.error("Couldn't load the rest of this lesson. Check your connection and try again.");
    } finally {
      // Only the fetch that still owns the latch may release it — an orphaned
      // one would otherwise clear the latch the new lesson's fetch is holding.
      if (lessonIdRef.current === lessonId) loadingMoreRef.current = false;
    }
  };

  // Keep the buffer topped up whenever the student moves.
  useEffect(() => {
    void ensureActivitiesLoaded(idx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idx, orderedActivities.length, activitiesTotal]);

  const activity = orderedActivities[idx];
  const attempt = activity && attempts[activity.id];
  const submitting = !!attempt && attempt.error === undefined;
  const grade = showLastResult && !attempt ? activity?.lastSubmission?.isCorrect : undefined;
  const wasCorrect = grade === true;
  const awaitingReview = grade === null;
  const result = showLastResult
    ? (attempt?.error ?? (grade === undefined ? null : resultMessage(grade)))
    : null;
  // Never advance past the loaded slice. Prefetch normally keeps this enabled;
  // on a slow request it briefly waits at the boundary instead of rendering an
  // undefined activity and trapping the student on a blank card.
  const canNext = idx < activitiesTotal - 1 && idx < orderedActivities.length - 1;
  const canPrev = idx > 0;

  const questionChunks = useMemo(
    // Blank lines separate paragraphs; single newlines and indentation stay
    // inside a chunk so code keeps its shape.
    () => (activity?.question || "").split(/\n\s*\n/).filter((chunk) => chunk.trim()),
    [activity?.question],
  );

  const currentKnowledgeLevel = activity ? (knowledgeLevels[activity.id] ?? null) : null;
  const currentTopicId = activity
    ? (topicSelection[activity.id] ?? activity.mainTopic?.id ?? null)
    : null;
  const currentFeedback = activity
    ? (feedbackByActivity[activity.id] ?? createFeedbackState())
    : createFeedbackState();
  const studentAnswer = activity ? (activity.type === "MCQ" ? mcq : text) : null;
  const isUserReady = Boolean(user);

  // Reset per-activity scratch state (answer inputs, last result, modal) the
  // moment the active activity changes, restoring the student's last answer and
  // its current grade if they already submitted one (#2030). Done during render
  // rather than in an effect so the new activity never renders with the
  // previous answer.
  const currentActivityId = activity?.id ?? null;
  if (currentActivityId !== prevActivityId) {
    setPrevActivityId(currentActivityId);
    setHintsRevealed(false);
    setTempKnowledgeLevel("");
    setShowKnowledgeModal(false);
    const last = activity?.lastSubmission;
    const answer = attempt?.answer ?? last?.answer;
    setMcq(answer?.answerOption ?? null);
    setText(answer?.answerText ?? "");
    setShowLastResult(true);
    setAnswerLocked(Boolean(last) && !attempt);
  }

  // Answer submission is a STUDENT-only capability scoped to THIS course, not a
  // global role check. A course TA keeps the learner surface but is not a
  // submitter — the answer route is 403 for them. The gate is the caller's
  // per-course enrollment role, resolved by the breadcrumb, and it FAILS CLOSED:
  // Submit is offered only once that role resolves to STUDENT for this course.
  //
  // We deliberately do NOT fall back to the global `/api/me` role while the
  // breadcrumb is unresolved. `/api/me` promotes to "TA" only when Core course
  // discovery succeeds AND finds a TA enrollment; when discovery *fails* it
  // returns the base STUDENT role instead (see server `authentication.js`), so a
  // real TA can read as a global STUDENT. A separately-delayed-or-failed
  // breadcrumb combined with that fallback would leave a dead Submit the server
  // then 403s. Failing closed keeps the control withheld — with a "checking
  // access" note while pending, a "couldn't verify" note if the breadcrumb
  // failed, and the TA note once a non-STUDENT role resolves (#1626).
  const canSubmitAnswers = viewerEnrollmentRole === "STUDENT";
  const submitState: "allowed" | "pending" | "unverified" | "withheld" = canSubmitAnswers
    ? "allowed"
    : !crumbsReady
      ? "pending"
      : breadcrumbFailed
        ? "unverified"
        : "withheld";
  // The study buddy is likewise a STUDENT-in-this-course capability: the
  // tutoring routes (`/teach`, `/guide`, `/custom`) and chat-session listing
  // 403 any non-STUDENT enrollment, so a TA's composer would be a dead control.
  // Fail closed on the exact same signal as Submit — withheld until the
  // per-course role resolves to STUDENT, so a TA with a BYOK key can't drive a
  // dead composer during the breadcrumb window either (#1626).
  const studyBuddyState: "allowed" | "pending" | "unverified" | "withheld" =
    viewerEnrollmentRole === "STUDENT"
      ? "allowed"
      : !crumbsReady
        ? "pending"
        : breadcrumbFailed
          ? "unverified"
          : "withheld";

  const submit = async () => {
    // Withhold Submit (U-TA-1); also guards the path even if the button is ever
    // reached programmatically for a non-submitter in this course.
    if (!activity || !user || !canSubmitAnswers || submitting) return;
    const isMcq = activity.type === "MCQ";
    if (isMcq ? mcq === null : !text.trim()) return;
    const answer = { answerOption: isMcq ? mcq : null, answerText: isMcq ? null : text };
    setAttempts((prev) => ({ ...prev, [activity.id]: { answer } }));
    setShowLastResult(true);
    try {
      const res = await api.submitAnswer(
        activity.id,
        answer.answerOption !== null ? { answerOption: answer.answerOption } : { answerText: text },
      );
      const isCorrect = res.isCorrect ?? null;
      const pendingReview = isCorrect === null;

      // Keep the answer on the row so leaving and returning restores it (#2030).
      // A pending answer isn't a wrong attempt, so leave the prior status alone;
      // completion is sticky like the server's (#1187).
      const lastSubmission: ActivityLastSubmission = {
        answer,
        isCorrect,
        score: null,
        aiFeedback: null,
        createdAt: new Date().toISOString(),
      };
      setOrderedActivities((prev) =>
        prev.map((a) => {
          if (a.id !== activity.id) return a;
          const updated: Activity = { ...a, lastSubmission };
          if (!pendingReview) {
            updated.completionStatus =
              isCorrect || a.completionStatus === "correct" ? "correct" : "incorrect";
          }
          return updated;
        }),
      );

      setAttempts((prev) => {
        const next = { ...prev };
        delete next[activity.id];
        return next;
      });

      setFeedbackByActivity((prev) => {
        const current = prev[activity.id] ?? createFeedbackState();
        if (
          current.promptShown ||
          current.submitted ||
          current.dismissed ||
          res.feedbackRequired === false ||
          res.feedbackAlreadySubmitted
        ) {
          return prev;
        }
        return {
          ...prev,
          [activity.id]: {
            ...current,
            promptShown: true,
            promptVisible: true,
            error: null,
          },
        };
      });
    } catch (e) {
      // #1660 review (ariqmuldi): the server 403s this endpoint for three
      // distinct reasons (server/src/routes/activities.js) — non-STUDENT
      // caller (a previewer, what this message is about), a real student
      // whose enrollment-sync is lagging, or content that got unpublished
      // mid-session. Gating on `previewRole` (the client's own, already-
      // resolved role) instead of the bare status code keeps a genuine
      // STUDENT/TA from seeing "this is a read-only preview" for one of the
      // other two, unrelated 403s.
      const error =
        e instanceof ApiHttpError && e.status === 403 && previewRole
          ? "Only enrolled students can submit answers — this is a read-only preview."
          : "There was a problem submitting.";
      setAttempts((prev) => ({ ...prev, [activity.id]: { answer, error } }));
    }
  };

  // Deliberate resubmission: unlock the restored answer for editing (#2030).
  const handleRetry = useCallback(() => {
    setAnswerLocked(false);
    setShowLastResult(false);
  }, []);

  // Direct set from the chat's inline chips — no dialog, no wall.
  const handleSelectKnowledgeLevel = useCallback(
    (level: string) => {
      if (!activity) return;
      setKnowledgeLevels((prev) => ({ ...prev, [activity.id]: level }));
    },
    [activity],
  );

  const handleAdjustKnowledgeLevel = useCallback(() => {
    setTempKnowledgeLevel(currentKnowledgeLevel ?? "");
    setShowKnowledgeModal(true);
  }, [currentKnowledgeLevel]);

  const handleTopicSelect = useCallback(
    (topicId: string | number) => {
      if (!activity) return;
      setTopicSelection((prev) => ({ ...prev, [activity.id]: topicId }));
    },
    [activity],
  );

  const handleGuideMe = useCallback(() => {
    if (!activity || wasCorrect) return;
    chatRef.current?.sendGuidePrompt();
    mobileTutorRef.current?.focus({ preventScroll: true });
    mobileTutorRef.current?.scrollIntoView({ block: "start" });
  }, [activity, wasCorrect]);

  const updateFeedbackState = useCallback(
    (updater: (current: StudentFeedbackState) => StudentFeedbackState) => {
      if (!activity) return;
      setFeedbackByActivity((prev) => ({
        ...prev,
        [activity.id]: updater(prev[activity.id] ?? createFeedbackState()),
      }));
    },
    [activity],
  );

  const handleFeedbackRating = useCallback(
    (rating: number) => {
      updateFeedbackState((current) => ({
        ...current,
        rating,
        error: null,
      }));
    },
    [updateFeedbackState],
  );

  const handleFeedbackNote = useCallback(
    (note: string) => {
      updateFeedbackState((current) => ({
        ...current,
        note,
      }));
    },
    [updateFeedbackState],
  );

  const handleDismissFeedback = useCallback(() => {
    updateFeedbackState((current) => ({
      ...current,
      promptVisible: false,
      dismissed: true,
      error: null,
    }));
  }, [updateFeedbackState]);

  const handleSubmitFeedback = useCallback(async () => {
    if (!activity || !currentFeedback.rating) return;

    updateFeedbackState((current) => ({
      ...current,
      saving: true,
      error: null,
    }));

    try {
      const feedbackApi = api as FeedbackApi;
      if (!(feedbackApi.submitActivityFeedback instanceof Function)) {
        throw new Error("Feedback service not available");
      }

      await feedbackApi.submitActivityFeedback(activity.id, {
        rating: currentFeedback.rating,
        note: currentFeedback.note.trim() || undefined,
      });

      updateFeedbackState((current) => ({
        ...current,
        saving: false,
        submitted: true,
        promptVisible: false,
        dismissed: false,
        error: null,
      }));
    } catch (error) {
      updateFeedbackState((current) => ({
        ...current,
        saving: false,
        error: "Could not save feedback right now. Please try again.",
      }));
    }
  }, [activity, currentFeedback.note, currentFeedback.rating, updateFeedbackState]);

  const handleConfirmKnowledge = () => {
    if (!activity || !tempKnowledgeLevel) {
      return;
    }
    setKnowledgeLevels((prev) => ({ ...prev, [activity.id]: tempKnowledgeLevel }));
    setShowKnowledgeModal(false);
  };

  const handleCancelKnowledge = () => {
    setShowKnowledgeModal(false);
  };

  // Push the current hierarchy into the bug-report provider so any submission
  // from the floating widget includes {course, module, lesson, activity}.
  useEffect(() => {
    setBugReportContext({
      courseOfferingId: course?.id ?? module?.courseOfferingId ?? null,
      moduleId: module?.id ?? null,
      lessonId: lesson?.id ?? null,
      activityId: activity?.id ?? null,
    });
  }, [
    activity?.id,
    clearBugReportContext,
    course?.id,
    lesson?.id,
    module?.courseOfferingId,
    module?.id,
    setBugReportContext,
  ]);

  // Critical cleanup: bug-report context lives in a higher-level provider, so
  // leaving it set after unmount would leak this lesson's IDs into reports
  // submitted from unrelated pages.
  useEffect(() => {
    return () => {
      clearBugReportContext();
    };
  }, [clearBugReportContext]);

  const topicOptions = activity
    ? [
        ...(activity.mainTopic
          ? [{ label: activity.mainTopic.name, value: activity.mainTopic.id }]
          : []),
        ...activity.secondaryTopics.map((topic) => ({ label: topic.name, value: topic.id })),
      ]
    : [];

  const breadcrumbItems = [
    { label: "Courses", href: "/student" },
    {
      label: course?.title || "Course",
      node:
        course?.id != null ? (
          <CourseSwitcher
            courseId={course.id}
            basePath="/student"
            currentTitle={course?.title || "Course"}
          />
        ) : undefined,
    },
    ...(module && lesson
      ? [
          {
            label: titleName(module.title),
            title: module.title,
            href: `/student/module/${lesson.moduleId}`,
          },
        ]
      : [{ label: "Module" }]),
    lesson?.title ? { label: titleName(lesson.title), title: lesson.title } : { label: "Lesson" },
  ];

  // #1334: placeholder crumbs first; after paint fetch ancestry and upgrade.
  // The `crumbsReady` / `breadcrumbFailed` / `viewerEnrollmentRole` states are
  // declared with the other player state above so the render-time lesson-change
  // reset (and the capability gate) can read them before this effect runs.
  useEffect(() => {
    let cancelled = false;
    setCrumbsReady(false);
    setBreadcrumbFailed(false);
    setCourse(null);
    setModule(null);
    setViewerEnrollmentRole(null);
    setOrderText(undefined);
    setNextLessonId(null);

    const frameId = requestAnimationFrame(() => {
      api
        .lessonBreadcrumb(lesson.id)
        .then((breadcrumb) => {
          if (cancelled) return;
          setModule(breadcrumb.module);
          setCourse(breadcrumb.course);
          setViewerEnrollmentRole(breadcrumb.viewerEnrollmentRole ?? null);
          setOrderText(`${breadcrumb.moduleOrdinal}.${breadcrumb.lessonOrdinal}`);
          setNextLessonId(breadcrumb.nextLessonId);
          setCrumbsReady(true);
        })
        .catch(() => {
          // Non-fatal: keep skeleton placeholders rather than blocking the
          // player. The capability gate treats a failed breadcrumb as
          // unresolved and fails closed — Submit is withheld with a "couldn't
          // verify your access" note rather than trusting the global role.
          if (!cancelled) {
            setBreadcrumbFailed(true);
            setCrumbsReady(true);
          }
        });
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(frameId);
    };
  }, [lesson.id]);

  const skeletonBreadcrumbItems = [
    { label: "Courses", href: "/student" },
    { label: "…" },
    { label: "…" },
    lesson?.title ? { label: titleName(lesson.title), title: lesson.title } : { label: "Lesson" },
  ];

  useShellBreadcrumbs(crumbsReady ? breadcrumbItems : skeletonBreadcrumbItems);

  const goPrev = useCallback(() => {
    if (activityScrollRef.current) activityScrollRef.current.scrollTop = 0;
    setIdx((i) => Math.max(0, i - 1));
  }, []);

  // Clamped to the lesson's true length, not the loaded slice — the next page
  // is fetched as the index approaches the boundary (#1207).
  const goNext = useCallback(() => {
    if (activityScrollRef.current) activityScrollRef.current.scrollTop = 0;
    setIdx((i) => Math.min(activitiesTotal - 1, i + 1));
  }, [activitiesTotal]);

  const questionNavigation = activitiesTotal > 0 && (
    <LessonQuestionNav
      questionNumber={idx + 1}
      questionCount={activitiesTotal}
      canPrev={canPrev}
      canNext={canNext}
      onPrev={goPrev}
      onNext={goNext}
      lessonEnd={
        !crumbsReady || breadcrumbFailed
          ? undefined
          : nextLessonId != null
            ? { href: `/student/lesson/${nextLessonId}`, label: "Next lesson" }
            : { href: `/student/module/${lesson.moduleId}`, label: "Back to module" }
      }
    />
  );

  const activityView = (
    <LessonActivityView
      activity={activity}
      questionChunks={questionChunks}
      questionNumber={idx + 1}
      questionCount={activitiesTotal}
      lessonTitle={titleName(lesson.title)}
      className={isMobile ? undefined : "rounded-none border-0 bg-transparent shadow-none"}
      mcq={mcq}
      onSelectMcq={(i) => {
        setMcq(i);
        // #1644: clear a prior wrong grade when the student re-picks an option,
        // so the new choice doesn't render already red before they resubmit.
        // (A correct grade disables the options, so this never clears one.)
        setShowLastResult(false);
      }}
      text={text}
      onTextChange={setText}
      submitting={submitting}
      onSubmit={submit}
      result={result}
      wasCorrect={wasCorrect}
      awaitingReview={awaitingReview}
      answerLocked={answerLocked}
      onRetry={handleRetry}
      submitState={submitState}
      isUserReady={isUserReady}
      onGuideMe={handleGuideMe}
      hintsRevealed={hintsRevealed}
      onToggleHints={() => setHintsRevealed((open) => !open)}
      feedback={currentFeedback}
      onFeedbackRating={handleFeedbackRating}
      onFeedbackNote={handleFeedbackNote}
      onFeedbackSubmit={handleSubmitFeedback}
      onFeedbackDismiss={handleDismissFeedback}
    />
  );

  const aiTutorPanel = (
    <StudentAiChat
      key={activity?.id ?? "none"}
      ref={chatRef}
      activity={activity}
      isUserReady={isUserReady}
      knowledgeLevel={currentKnowledgeLevel}
      onSelectKnowledgeLevel={handleSelectKnowledgeLevel}
      onAdjustKnowledgeLevel={handleAdjustKnowledgeLevel}
      topicOptions={topicOptions}
      currentTopicId={currentTopicId}
      onSelectTopic={handleTopicSelect}
      studentAnswer={studentAnswer}
      studyBuddyState={studyBuddyState}
      className="h-full"
      isPreview={Boolean(previewRole)}
    />
  );

  return (
    <div className="flex h-[calc(100dvh-var(--header-height))] min-h-[32rem] flex-col gap-4 px-4 py-4 max-md:h-[calc(100dvh-var(--header-height)-3.5rem)] lg:px-6">
      {/* #1660: shrink-0 like the hero below it — grows this fixed-height
          layout's header area rather than eating into the flex-1 activity/
          chat split, which assumes it gets whatever space the header leaves. */}
      {previewRole && (
        <div className="shrink-0">
          <StudentPreviewBanner role={previewRole} exitHref={`/instructor/lesson/${lesson.id}`} />
        </div>
      )}
      <div className="flex shrink-0 flex-col gap-4" data-tour="student-lesson-progress">
        <ModuleHero
          compact
          orderText={orderText}
          eyebrow="Lesson"
          title={lesson?.title || "Lesson"}
          // The lesson body renders in full under the hero (#2026), so no excerpt here.
          description={module?.title || undefined}
          accentColor={accentColor}
          stats={
            activitiesTotal > 0
              ? [
                  {
                    // The lesson total, matching the "Question N of M" counter
                    // on the card below — the loaded slice would disagree with
                    // it, and its denominator would grow as pages append.
                    label: `of ${activitiesTotal} question${activitiesTotal === 1 ? "" : "s"}`,
                    value: idx + 1,
                    accent: true,
                  },
                ]
              : undefined
          }
          progress={
            activitiesTotal > 0
              ? {
                  completed: orderedActivities.filter((a) => a.completionStatus === "correct")
                    .length,
                  pending: orderedActivities.filter(
                    (a) => a.completionStatus !== "correct" && a.lastSubmission?.isCorrect === null,
                  ).length,
                  total: activitiesTotal,
                }
              : null
          }
        />
        {/* Capped so a long reading scrolls inside instead of squeezing the split below. */}
        {lesson?.contentMd?.trim() && (
          <LessonReading contentMd={lesson.contentMd} className="max-h-[35vh]" />
        )}
      </div>

      {/* The AI study buddy gets equal billing with the question, not a
          cramped sidebar — a resizable split on desktop, both panels
          filling the available height. Below the mobile breakpoint the split
          collapses to a single stacked column instead of squeezing two panes
          side by side. */}
      {isMobile ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          {questionNavigation}
          <div
            ref={activityScrollRef}
            className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto pb-2"
          >
            {activityView}
            <div
              ref={mobileTutorRef}
              tabIndex={-1}
              className="flex h-[600px] shrink-0 flex-col rounded-lg focus-visible:ring-2 focus-visible:ring-ring"
            >
              {aiTutorPanel}
            </div>
          </div>
        </div>
      ) : (
        <ResizablePanelGroup direction="horizontal" className="min-h-0 flex-1 gap-3">
          <ResizablePanel
            defaultSize={48}
            minSize={35}
            className="flex min-w-0 flex-col rounded-[0.875rem] border border-border bg-linear-to-b from-muted/35 to-card"
          >
            {questionNavigation && (
              <div className="mx-4 flex min-h-[54px] shrink-0 items-center border-b border-border/70">
                {questionNavigation}
              </div>
            )}
            <div ref={activityScrollRef} className="min-h-0 flex-1 overflow-y-auto pb-2">
              <div className="mx-auto max-w-2xl">{activityView}</div>
            </div>
          </ResizablePanel>
          <ResizableHandle withHandle />
          <ResizablePanel defaultSize={52} minSize={30} className="min-w-0">
            {aiTutorPanel}
          </ResizablePanel>
        </ResizablePanelGroup>
      )}

      {/* Pre-Chat Modal */}
      <Dialog
        open={showKnowledgeModal}
        onOpenChange={(open) => {
          if (!open) handleCancelKnowledge();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-accent/15 text-accent">
              <IconSparkles size={24} aria-hidden="true" />
            </div>
            <DialogTitle>Before we start</DialogTitle>
            <DialogDescription>Help me personalize your learning experience.</DialogDescription>
          </DialogHeader>

          {/* Knowledge Level */}
          <div className="space-y-3">
            <div className="flex items-center gap-1.5">
              <p className="text-sm font-semibold text-foreground">
                What&apos;s your knowledge level on this topic?
              </p>
              <HelpHint {...AI_TUTOR_HELP.knowledgeLevel} LinkComponent={Link} />
            </div>
            <div className="grid grid-cols-3 gap-3">
              {KNOWLEDGE_LEVELS.map((level) => (
                <button
                  key={level.value}
                  type="button"
                  onClick={() => setTempKnowledgeLevel(level.value)}
                  className={cn(
                    "rounded-[var(--radius-lg)] border-2 p-4 text-left transition-colors",
                    tempKnowledgeLevel === level.value
                      ? "border-secondary bg-secondary/10 ring-1 ring-inset ring-secondary"
                      : "border-border hover:border-muted-foreground/30",
                  )}
                >
                  <div className="text-sm font-semibold text-foreground">{level.label}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{level.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <DialogFooter>
            <Button variant="secondary" onClick={handleCancelKnowledge}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={handleConfirmKnowledge}
              disabled={!tempKnowledgeLevel}
            >
              Start guidance
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * A missing record, a malformed id, or a route this role may not open all land
 * on the generic 404 inside the shell — see `RouteErrorState`.
 */
export { RouteErrorState as ErrorBoundary };
