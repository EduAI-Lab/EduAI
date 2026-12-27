/**
 * @file The focused "one question at a time" authoring surface for the
 * student lesson player.
 *
 * Extracted out of `routes/student.lesson.tsx` so the same question/answer
 * flow can be rendered once and reused across the desktop (resizable split)
 * and mobile (stacked) layouts without mounting two live copies of anything
 * stateful — this component itself is fully controlled by its parent, so
 * rendering it twice would be safe, but keeping one call site per layout
 * keeps the route component readable.
 *
 * Owns no state — every value and callback is passed down from
 * `StudentLessonPlayer`, which remains the single source of truth for
 * answer state, submission, and feedback.
 */
import { SHOW_ACTIVITY_FEEDBACK_CARD } from "~/lib/ui-flags";
import {
  IconBulb,
  IconMessageCircle,
  IconChevronLeft,
  IconChevronRight,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";
import { Link } from "react-router";
import { AnswerOption, Badge, Button, Card } from "@eduai/ui";
import StudentActivityFeedbackCard from "~/components/StudentActivityFeedbackCard";
import { QuestionFigure } from "~/components/QuestionFigure";
import { Spinner } from "@eduai/ui";
import type { Activity } from "~/lib/types";
import { looksLikeCode } from "~/lib/question-text";
import { cn } from "~/lib/utils";

export type LessonActivityFeedbackState = {
  rating: number | null;
  note: string;
  promptShown: boolean;
  promptVisible: boolean;
  submitted: boolean;
  dismissed: boolean;
  saving: boolean;
  error: string | null;
};

type LessonActivityViewProps = {
  activity: Activity | undefined;
  questionChunks: string[];
  questionNumber: number;
  questionCount: number;
  lessonTitle?: string;
  className?: string;

  mcq: number | null;
  onSelectMcq: (index: number) => void;
  text: string;
  onTextChange: (value: string) => void;

  submitting: boolean;
  onSubmit: () => void;
  result: string | null;
  wasCorrect: boolean;
  /** The result is awaiting staff grading: render it neutral, not as an error. */
  awaitingReview?: boolean;
  /** A restored answer is read-only until the student retries (#2030). */
  answerLocked: boolean;
  onRetry: () => void;
  /**
   * The caller's answer-submission capability for this course (#1626).
   * Recording a graded attempt is a STUDENT-enrolment path; a course TA keeps
   * the learner surface but is not a submitter (`POST /questions/:id/answer` is
   * 403 for them). Answer inputs and Submit are offered only in `"allowed"`;
   * otherwise they are withheld and a short note explains why, rather than
   * leaving a dead button (U-TA-1). The gate fails closed while the caller's
   * per-course role is unresolved:
   * - `"pending"`   — the breadcrumb that resolves the course role is in flight.
   * - `"unverified"`— that lookup failed; the role could not be confirmed.
   * - `"withheld"`  — a resolved non-STUDENT role (a course TA).
   */
  submitState: "allowed" | "pending" | "unverified" | "withheld";

  isUserReady: boolean;
  onGuideMe: () => void;

  /** Whether the student has revealed this activity's hints (#2029). */
  hintsRevealed: boolean;
  onToggleHints: () => void;

  feedback: LessonActivityFeedbackState;
  onFeedbackRating: (rating: number) => void;
  onFeedbackNote: (note: string) => void;
  onFeedbackSubmit: () => void;
  onFeedbackDismiss: () => void;
};

/**
 * Renders the current activity's question, answer input, submit/guide
 * actions, immediate result, and post-submission feedback prompt.
 */
export function LessonActivityView({
  activity,
  questionChunks,
  questionNumber,
  questionCount,
  lessonTitle,
  className,
  mcq,
  onSelectMcq,
  text,
  onTextChange,
  submitting,
  onSubmit,
  result,
  wasCorrect,
  awaitingReview = false,
  answerLocked,
  onRetry,
  submitState,
  isUserReady,
  onGuideMe,
  hintsRevealed,
  onToggleHints,
  feedback,
  onFeedbackRating,
  onFeedbackNote,
  onFeedbackSubmit,
  onFeedbackDismiss,
}: LessonActivityViewProps) {
  const canSubmitAnswers = submitState === "allowed";
  // Label shown under the (disabled) Submit + Guide me actions when the quiz is
  // withheld. Pending and unverified are the fail-closed states for an
  // unresolved course role; a resolved non-STUDENT (a course TA) gets the
  // definitive note. Both quiz actions are STUDENT-in-this-course capabilities —
  // Submit records an attempt (403 for a TA) and Guide me drives the study buddy
  // (also withheld for a TA) — so one label covers both.
  const withheldNote =
    submitState === "pending"
      ? "Checking your access…"
      : submitState === "unverified"
        ? "Couldn't verify your access. Reload to try again."
        : "Only students of this course can interact with quizzes.";
  // Render the whole quiz visually disabled once a
  // resolved non-STUDENT role — or an unconfirmable one — means it is not
  // interactive (#1626). The question navigation stays full-strength and enabled so
  // a TA can still page through and review every question as course content. We
  // deliberately do NOT mute during "pending": a real STUDENT briefly hits that
  // state on every lesson load while the breadcrumb resolves, and should not see
  // the quiz flash greyed.
  const quizMuted = submitState === "withheld" || submitState === "unverified";
  const hints = (activity?.hints ?? []).filter((hint) => hint.trim());
  const hintsId = activity ? `activity-${activity.id}-hints` : undefined;

  return (
    <Card
      className={cn(
        "shrink-0 gap-5 rounded-[0.875rem] p-4 sm:px-6 sm:py-5",
        quizMuted && "opacity-60 transition-opacity",
        className,
      )}
    >
      <section
        aria-label={`Question ${questionNumber} of ${questionCount}`}
        aria-disabled={quizMuted || undefined}
        data-tour="student-question-card"
        className="reading-surface space-y-2.5"
      >
        {activity?.mainTopic?.name && activity.mainTopic.name !== lessonTitle && (
          <p className="wrap-anywhere text-xs font-medium text-muted-foreground">
            {activity.mainTopic.name}
          </p>
        )}
        {questionChunks.map((chunk, index) =>
          looksLikeCode(chunk) ? (
            <pre
              key={index}
              className="wrap-anywhere whitespace-pre-wrap rounded-md bg-muted/50 px-3 py-2 font-mono text-sm leading-relaxed text-foreground sm:text-base"
            >
              {chunk}
            </pre>
          ) : (
            <p
              key={index}
              className="wrap-anywhere whitespace-pre-line text-xl leading-snug font-medium tracking-tight text-pretty text-foreground sm:text-[1.375rem]"
            >
              {chunk}
            </p>
          ),
        )}
        {activity?.figure && <QuestionFigure figure={activity.figure} className="pt-1" />}
        {hints.length > 0 && (
          <div className="space-y-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={onToggleHints}
              aria-expanded={hintsRevealed}
              aria-controls={hintsId}
            >
              <IconBulb className="mr-1 h-4 w-4" aria-hidden="true" />
              {`${hintsRevealed ? "Hide" : "Show"} hint${hints.length > 1 ? "s" : ""}`}
            </Button>
            {hintsRevealed && (
              <div
                id={hintsId}
                className="rounded-[var(--radius-lg)] border border-border bg-muted/40 p-4 text-sm text-foreground"
              >
                {hints.length === 1 ? (
                  <p className="whitespace-pre-wrap">{hints[0]}</p>
                ) : (
                  <ol className="list-decimal list-inside space-y-1">
                    {hints.map((hint, index) => (
                      <li key={index} className="whitespace-pre-wrap">
                        {hint}
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            )}
          </div>
        )}

        {activity?.secondaryTopics && activity.secondaryTopics.length > 0 && (
          <p className="wrap-anywhere text-xs text-muted-foreground">
            Also covers {activity.secondaryTopics.map((topic) => topic.name).join(", ")}
          </p>
        )}
      </section>

      <div
        data-tour="student-answer-card"
        aria-disabled={quizMuted || undefined}
        className="space-y-3"
      >
        {activity?.type === "MCQ" ? (
          Array.isArray(activity?.options?.choices) ? (
            <div className="grid gap-2" role="radiogroup" aria-label="Answer choices">
              {activity.options.choices.map((choice, i) => {
                const graded = result !== null && !awaitingReview;
                const state = graded
                  ? mcq === i
                    ? wasCorrect
                      ? "correct"
                      : "incorrect"
                    : "default"
                  : mcq === i
                    ? "selected"
                    : "default";
                return (
                  <AnswerOption
                    key={i}
                    letter={String.fromCharCode(65 + i)}
                    state={state}
                    size="compact"
                    letterVariant="plain"
                    className={cn(
                      "min-h-11 items-center rounded-xl px-3",
                      state === "default" &&
                        "border-transparent bg-muted/35 hover:bg-muted/65 disabled:hover:bg-muted/35",
                      state === "selected" && "border-secondary/40 bg-secondary/10 ring-0",
                    )}
                    selected={mcq === i}
                    disabled={submitting || wasCorrect || answerLocked || !canSubmitAnswers}
                    onSelect={() => onSelectMcq(i)}
                  >
                    {choice}
                  </AnswerOption>
                );
              })}
            </div>
          ) : (
            <div className="rounded-[var(--radius-lg)] bg-destructive/10 p-4 text-sm text-destructive">
              This question's options are misconfigured.
            </div>
          )
        ) : (
          <textarea
            aria-label="Your answer"
            aria-invalid={result !== null && !awaitingReview && !wasCorrect ? true : undefined}
            data-answer-state={
              result !== null && !awaitingReview ? (wasCorrect ? "correct" : "incorrect") : "open"
            }
            value={text}
            rows={4}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder="Type your answer…"
            spellCheck={false}
            disabled={!canSubmitAnswers || answerLocked}
            className={cn(
              "max-h-40 min-h-24 w-full resize-y overflow-auto rounded-xl border bg-input px-3 py-2 text-base whitespace-pre-wrap break-words",
              "placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              "disabled:cursor-not-allowed disabled:opacity-50",
              result !== null && !awaitingReview && wasCorrect
                ? "border-[var(--color-success-500)] bg-[var(--color-success-100)]"
                : result !== null && !awaitingReview
                  ? "border-destructive/40 bg-destructive/10"
                  : "border-border",
            )}
          />
        )}

        {/* Actions — both quiz controls are STUDENT-in-this-course only, so
              they are disabled together when the quiz is withheld (#1626). */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {answerLocked && !wasCorrect ? (
            // Resubmitting a restored answer is a deliberate step (#2030).
            <Button
              variant="primary"
              size="sm"
              className="rounded-full px-4"
              onClick={onRetry}
              disabled={!canSubmitAnswers}
            >
              {awaitingReview ? "Edit answer" : "Try again"}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="sm"
              className="rounded-full px-4"
              onClick={onSubmit}
              disabled={
                !canSubmitAnswers ||
                submitting ||
                wasCorrect ||
                (activity?.type === "MCQ" ? mcq === null : text.trim() === "")
              }
            >
              {submitting ? (
                <>
                  <Spinner className="mr-1" />
                  Submitting…
                </>
              ) : (
                "Submit answer"
              )}
            </Button>
          )}

          <Button
            variant="ghost"
            size="sm"
            onClick={onGuideMe}
            disabled={!canSubmitAnswers || wasCorrect || !isUserReady}
            data-tour="student-guide-button"
            className="gap-2 rounded-full px-3 text-primary-text hover:bg-secondary/10"
          >
            Guide me
            <IconMessageCircle className="size-4" aria-hidden="true" />
          </Button>
        </div>

        {!canSubmitAnswers && (
          <p
            role="note"
            className={cn(
              "rounded-[var(--radius-lg)] px-3 py-2 text-sm",
              // Stronger contrast when the card is muted so the reason stays
              // legible through the reduced opacity.
              quizMuted ? "bg-muted text-foreground" : "bg-muted/60 text-muted-foreground",
            )}
          >
            {withheldNote}
          </p>
        )}

        {/* Result feedback */}
        {result && (
          <div
            role="status"
            data-result-state={wasCorrect ? "correct" : awaitingReview ? "pending" : "incorrect"}
            className={cn(
              "flex items-start gap-3 rounded-[var(--radius-lg)] p-4",
              wasCorrect
                ? "border border-[var(--color-success-500)] bg-[var(--color-success-100)] text-[var(--color-success-700)]"
                : awaitingReview
                  ? "border border-border bg-muted/60 text-foreground"
                  : "border border-destructive/40 bg-destructive/10 text-destructive",
            )}
          >
            {wasCorrect ? (
              <IconCircleCheck className="h-5 w-5 shrink-0" aria-hidden="true" />
            ) : (
              <IconInfoCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
            )}
            <span className="min-w-0 font-medium break-words">{result}</span>
            {awaitingReview && (
              <Badge variant="muted" size="sm" className="ml-auto shrink-0">
                Awaiting review
              </Badge>
            )}
          </div>
        )}

        {SHOW_ACTIVITY_FEEDBACK_CARD &&
          activity &&
          feedback.promptShown &&
          !feedback.dismissed &&
          (feedback.promptVisible || feedback.submitted) && (
            <StudentActivityFeedbackCard
              rating={feedback.rating}
              note={feedback.note}
              saving={feedback.saving}
              submitted={feedback.submitted}
              error={feedback.error}
              onSelectRating={onFeedbackRating}
              onNoteChange={onFeedbackNote}
              onSubmit={onFeedbackSubmit}
              onDismiss={onFeedbackDismiss}
            />
          )}
      </div>
    </Card>
  );
}

type LessonQuestionNavProps = {
  questionNumber: number;
  questionCount: number;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  /** Shown in place of the disabled Next button on the last question. */
  lessonEnd?: { href: string; label: string };
};

export function LessonQuestionNav({
  questionNumber,
  questionCount,
  canPrev,
  canNext,
  onPrev,
  onNext,
  lessonEnd,
}: LessonQuestionNavProps) {
  return (
    <nav
      aria-label="Question navigation"
      className="mx-auto grid w-full max-w-2xl shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1"
    >
      <Button
        variant="ghost"
        size="sm"
        className="min-w-0 justify-self-start gap-1 px-2"
        disabled={!canPrev}
        onClick={onPrev}
      >
        <IconChevronLeft className="size-4 shrink-0" aria-hidden="true" />
        <span className="max-[360px]:sr-only">Previous</span>
      </Button>
      <span
        aria-live="polite"
        aria-atomic="true"
        className="text-xs font-medium tabular-nums text-muted-foreground"
      >
        Question {questionNumber} of {questionCount}
      </span>
      {lessonEnd && questionNumber === questionCount ? (
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-auto min-h-8 min-w-0 justify-self-end gap-1 px-2 text-right whitespace-normal"
        >
          <Link to={lessonEnd.href}>
            {lessonEnd.label}
            <IconChevronRight className="size-4 shrink-0" aria-hidden="true" />
          </Link>
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="min-w-0 justify-self-end gap-1 px-2"
          disabled={!canNext}
          onClick={onNext}
        >
          Next
          <IconChevronRight className="size-4 shrink-0" aria-hidden="true" />
        </Button>
      )}
    </nav>
  );
}

export default LessonActivityView;
