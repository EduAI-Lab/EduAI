/**
 * Renders a single question/variant on the course Questions tab using the shared
 * @eduai/ui QuestionCard (the canonical question display). Actions (create variant, bank membership) live in the kebab menu; permissions gate the variant action and pages decide which bank actions to pass.
 */
import {
  QuestionCard as QuestionPreviewCard,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  questionStatus,
  variantLabel,
} from "@eduai/ui";
import type { QuestionCardChoice, QuestionDifficulty as UiDifficulty } from "@eduai/ui";

import {
  IconChevronDown,
  IconChevronUp,
  IconCopy,
  IconDots,
  IconFolderPlus,
  IconFolderShare,
  IconTrash,
} from "@tabler/icons-react";
import { Button } from "@eduai/ui";
import { useQmPermissionsForCourse } from "@/hooks/useQmPermissions";
import { formatCourseAccessLevel } from "@/lib/rbac/course-labels";
import { markCorrectChoices } from "@/lib/mcq";
import type { QuestionVariantEntry, QuestionType } from "../../types/question";

interface QuestionCardProps {
  entry: QuestionVariantEntry;
  questionNumber: number;
  onView: (entry: QuestionVariantEntry) => void;
  onCreateVariant: (entry: QuestionVariantEntry) => void;
  /** Optional bank action — shown in the kebab when provided. */
  onRemoveFromBank?: (entry: QuestionVariantEntry) => void;
  /** Move the whole question out of the bank in view — shown in the kebab when provided. */
  onMoveToBank?: (entry: QuestionVariantEntry) => void;
  /** Add the whole question to another bank — shown in the kebab when provided. */
  onAddToBank?: (entry: QuestionVariantEntry) => void;
  /**
   * 1-based ordinal of this variant among its question's variants (the primary/base
   * variant is excluded). Resolved by the caller, which sees the full variant list.
   * Omitted for the base question.
   */
  variantNumber?: number;
  /** Dense single-column variant for the cross-course Question Bank page. */
  compact?: boolean;
  expanded?: boolean;
  onToggleExpanded?: () => void;
}

const TYPE_LABELS = {
  MCQ: "Multiple Choice",
  SA: "Short Answer",
  LA: "Long Answer",
} satisfies Record<QuestionType, string>;

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const formatUpdated = (iso?: string | null) => {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return undefined;
  return `Updated ${date.toLocaleDateString()}`;
};

export const QuestionCard = ({
  entry,
  questionNumber,
  onView,
  onCreateVariant,
  onRemoveFromBank,
  onMoveToBank,
  onAddToBank,
  variantNumber,
  compact = false,
  expanded = false,
  onToggleExpanded,
}: QuestionCardProps) => {
  const { canCreateQuestion, access, accessLoading, hasCourseAccess } = useQmPermissionsForCourse(
    entry.courseId ?? null,
  );
  const canWriteInCourse = hasCourseAccess && !accessLoading;
  const { variant } = entry;

  const difficulty = variant.difficulty ?? "medium";
  const isVariant = variant.referenceId != null;
  // A variant always belongs to the same question as its base (shared questionId), so
  // showing both the variant's id and the parent's would be redundant. Instead the top
  // identity reads "Variant N of #Q" (or "Question #Q" for the base) — one id, no repeat.
  const identity = isVariant
    ? variantLabel({ referenceId: entry.questionId, variantNumber })
    : `Question #${entry.questionId}`;
  const topics = [...(entry.secondaryTopicNames ?? [])];
  if (entry.primaryTopicId) {
    topics.unshift(entry.primaryTopicName ?? `Topic ${entry.primaryTopicId}`);
  }
  if (access === "ta") topics.push(`${formatCourseAccessLevel("ta")} · own edits only`);

  const isAi = Boolean(entry.isAiGenerated || variant.isAiGenerated);

  const choices: QuestionCardChoice[] | undefined =
    entry.questionType === "MCQ" && variant.choices
      ? (() => {
          const correctFlags = markCorrectChoices(variant.answer, variant.choices ?? [], {
            selectAllThatApply: variant.selectAllThatApply,
            correctAnswers: variant.correctAnswers,
          });
          return variant.choices.map((choice, i) => ({
            letter: choice.letter,
            text: choice.text,
            correct: correctFlags[i],
          }));
        })()
      : undefined;

  const canCreateVariant = canCreateQuestion && canWriteInCourse;
  const showMenu = canCreateVariant || Boolean(onRemoveFromBank || onMoveToBank || onAddToBank);
  const menu = showMenu ? (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Question actions"
        className="inline-flex size-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(e) => e.stopPropagation()}
      >
        <IconDots className="size-[18px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
        {canCreateVariant && (
          <DropdownMenuItem onSelect={() => onCreateVariant(entry)}>
            <IconCopy className="size-4" /> Create variant
          </DropdownMenuItem>
        )}
        {onMoveToBank && (
          <DropdownMenuItem onSelect={() => onMoveToBank(entry)}>
            <IconFolderShare className="size-4" /> Edit banks…
          </DropdownMenuItem>
        )}
        {onAddToBank && (
          <DropdownMenuItem onSelect={() => onAddToBank(entry)}>
            <IconFolderPlus className="size-4" /> Add to bank…
          </DropdownMenuItem>
        )}
        {onRemoveFromBank && (
          <DropdownMenuItem
            className="text-destructive focus:text-destructive"
            onSelect={() => onRemoveFromBank(entry)}
          >
            <IconTrash className="size-4" /> Remove from bank
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  ) : undefined;

  return (
    <QuestionPreviewCard
      onClick={() => onView(entry)}
      size={compact || !expanded ? "compact" : "default"}
      preview={!expanded}
      type={TYPE_LABELS[entry.questionType]}
      difficulty={capitalize(difficulty)}
      difficultyLevel={difficulty as UiDifficulty}
      ai={isAi}
      identity={identity}
      status={questionStatus(!!entry.isDraft)}
      question={variant.questionText}
      choices={choices}
      answer={choices ? undefined : (variant.answer ?? undefined)}
      topics={topics}
      updatedLabel={formatUpdated(variant.updatedAt ?? variant.createdAt)}
      menu={
        <>
          {onToggleExpanded && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label={expanded ? `Collapse ${identity}` : `Expand ${identity}`}
              aria-expanded={expanded}
              onClick={onToggleExpanded}
            >
              {expanded ? (
                <IconChevronUp className="size-4" />
              ) : (
                <IconChevronDown className="size-4" />
              )}
            </Button>
          )}
          {menu}
        </>
      }
    />
  );
};
