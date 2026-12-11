/**
 * Step 3 (AI path) results: one card per generated draft with a "keep" checkbox (unchecked
 * cards are dimmed), formatted question/answer content, and Edit, Discard and Regenerate actions.
 */
import type { ReactNode } from "react";
import { Button, Card, CardContent, Checkbox, cn } from "@eduai/ui";
import { IconPencil, IconRefresh, IconTrash } from "@tabler/icons-react";
import { QuestionPreviewContent } from "@/components/questions/QuestionPreviewContent";
import type { MCQChoice, QuestionType } from "@/types/question";

export interface WizardDraftView {
  id?: number;
  questionType: QuestionType;
  questionText: string;
  choices: MCQChoice[];
  answer: string;
  selectAllThatApply: boolean;
  correctAnswers: string[];
  keep: boolean;
}

interface WizardDraftListProps {
  drafts: WizardDraftView[];
  onKeepChange: (index: number, keep: boolean) => void;
  onEdit: (index: number) => void;
  onRegenerate: (index: number) => void;
  onDiscard: (index: number) => void;
  /** Index of the draft being regenerated, if any. */
  regeneratingIndex?: number | null;
  /** Per-draft validation message shown after a failed save. */
  errors?: (string | undefined)[];
  disabled?: boolean;
  renderBankChoices?: (index: number) => ReactNode;
}

export function WizardDraftList({
  drafts,
  onKeepChange,
  onEdit,
  onRegenerate,
  onDiscard,
  regeneratingIndex = null,
  errors = [],
  disabled = false,
  renderBankChoices,
}: WizardDraftListProps) {
  return (
    <ol className="flex flex-col gap-4" aria-label="Generated drafts">
      {drafts.map((draft, index) => {
        const n = index + 1;
        const regenerating = regeneratingIndex === index;
        return (
          <li key={draft.id ?? index}>
            <Card className={cn("transition-opacity", !draft.keep && "opacity-60")}>
              <CardContent className="flex flex-col gap-3 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <Checkbox
                      checked={draft.keep}
                      onCheckedChange={(v) => onKeepChange(index, v === true)}
                      disabled={disabled}
                      aria-label={`Keep draft ${n}`}
                    />
                    Draft {n}
                  </label>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => onEdit(index)}
                      disabled={disabled || regenerating}
                    >
                      <IconPencil className="size-4" aria-hidden />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-1.5 text-destructive hover:text-destructive"
                      onClick={() => onDiscard(index)}
                      disabled={disabled || regenerating}
                      aria-label={`Discard draft ${n}`}
                    >
                      <IconTrash className="size-4" aria-hidden />
                      Discard
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-8"
                      onClick={() => onRegenerate(index)}
                      disabled={disabled || regenerating}
                      aria-label={`Regenerate draft ${n}`}
                    >
                      <IconRefresh className={cn("size-4", regenerating && "animate-spin")} />
                    </Button>
                  </div>
                </div>

                <QuestionPreviewContent {...draft} />
                {renderBankChoices?.(index)}

                {errors[index] && <p className="text-xs text-destructive">{errors[index]}</p>}
              </CardContent>
            </Card>
          </li>
        );
      })}
    </ol>
  );
}
