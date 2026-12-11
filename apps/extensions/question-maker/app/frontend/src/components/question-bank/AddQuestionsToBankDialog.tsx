/**
 * Multi-select dialog to add existing course questions to a Core question bank.
 * Questions already in the bank are shown but not selectable.
 */
import { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Button,
  Input,
  Badge,
} from "@eduai/ui";
import { isAxiosError } from "axios";
import { toast } from "sonner";
import { courseService } from "../../services/courseService";
import { questionService } from "../../services/questionService";
import { questionBankService } from "../../services/questionBankService";
import type { Question } from "../../types/question";
import type { Topic } from "../../types/topic";
import { questionTypeLabels } from "../../types/question";
import { BankTopicPicker } from "./BankTopicPicker";

interface AddQuestionsToBankDialogProps {
  open: boolean;
  onClose: () => void;
  courseId: number | null;
  bankId: string | null;
  bankName?: string;
  initialTopicIds?: string[];
  onAdded?: (addedCount: number) => void;
}

const filterControlClass =
  "h-9 w-full rounded-md border border-input bg-background px-2 text-sm disabled:opacity-50";

function questionLabel(q: Question): string {
  const text = q.variants?.[0]?.questionText?.trim();
  if (text) return text.length > 120 ? `${text.slice(0, 117)}…` : text;
  if (q.description?.trim()) return q.description.trim();
  return `Question #${q.id}`;
}

export function AddQuestionsToBankDialog({
  open,
  onClose,
  courseId,
  bankId,
  bankName,
  initialTopicIds,
  onAdded,
}: AddQuestionsToBankDialogProps) {
  const [questions, setQuestions] = useState<Question[]>([]);
  const [memberIds, setMemberIds] = useState<Set<number>>(new Set());
  const [selectedQuestions, setSelectedQuestions] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [topics, setTopics] = useState<Topic[] | null>([]);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [type, setType] = useState("");
  const [difficulty, setDifficulty] = useState("");

  const clearFilters = () => {
    setSelectedTopics([]);
    setType("");
    setDifficulty("");
  };
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !courseId || !bankId) return;
    let cancelled = false;
    setSelectedQuestions(new Set());
    setSearch("");
    setSelectedTopics([]);
    setType("");
    setDifficulty("");
    setTopics([]);
    setLoadError(null);
    setIsLoading(true);
    void (async () => {
      try {
        const [allQuestions, bankQuestions, courseTopics] = await Promise.all([
          questionService.getQuestions({ courseId }),
          questionService.getQuestions({ courseId, questionBankId: bankId }),
          courseService.getCourseTopics(courseId).catch(() => null),
        ]);
        if (cancelled) return;
        setQuestions(allQuestions);
        setMemberIds(new Set(bankQuestions.map((question) => question.id)));
        setTopics(courseTopics ?? null);
        setSelectedTopics(
          (initialTopicIds ?? []).filter((id) => courseTopics?.some((topic) => topic.id === id)),
        );
      } catch (error: any) {
        if (!cancelled) {
          setQuestions([]);
          setMemberIds(new Set());
          setLoadError(
            error?.response?.data?.error || error?.message || "Failed to load questions",
          );
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, courseId, bankId, initialTopicIds]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    return questions.filter((question) => {
      const variant = question.variants?.[0];
      if (type && question.type !== type) return false;
      if (difficulty && variant?.difficulty !== difficulty) return false;
      if (
        selectedTopics.length &&
        !selectedTopics.some(
          (topicId) =>
            question.primaryTopicId === topicId || variant?.secondaryTopicsId?.includes(topicId),
        )
      )
        return false;

      const text = `${question.id} ${question.description ?? ""} ${variant?.questionText ?? ""}`;
      return text.toLowerCase().includes(query);
    });
  }, [questions, search, selectedTopics, type, difficulty]);

  const hasFilters = selectedTopics.length > 0 || type !== "" || difficulty !== "";

  const toggle = (id: number) => {
    if (memberIds.has(id)) return;
    setSelectedQuestions((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleAdd = async () => {
    if (!courseId || !bankId || selectedQuestions.size === 0 || isSaving) return;
    setIsSaving(true);
    let added = 0;
    let alreadyInBank = 0;
    let failed = 0;
    try {
      for (const questionId of selectedQuestions) {
        if (memberIds.has(questionId)) continue;
        try {
          await questionBankService.addQuestionToBank(courseId, bankId, questionId);
          added += 1;
        } catch (err) {
          // Core answers 409 when the bank already holds the question (added
          // elsewhere since this dialog loaded): it is where the user wants it.
          if (isAxiosError(err) && err.response?.status === 409) alreadyInBank += 1;
          else failed += 1;
        }
      }
      if (added > 0) {
        const notes = [
          alreadyInBank ? `${alreadyInBank} already in the bank` : "",
          failed ? `${failed} failed` : "",
        ].filter(Boolean);
        toast("Questions added", {
          description: `${added} question${added === 1 ? "" : "s"} added to ${bankName || "bank"}${
            notes.length ? ` (${notes.join(", ")})` : ""
          }.`,
        });
        onAdded?.(added);
        onClose();
      } else if (alreadyInBank > 0 && failed === 0) {
        toast("Already in bank", {
          description: `${alreadyInBank === 1 ? "That question is" : "Those questions are"} already in ${
            bankName || "this bank"
          }.`,
        });
        // Refresh so the list shows the memberships the dialog didn't know about.
        onAdded?.(0);
        onClose();
      } else {
        toast.error("Could not add questions", {
          description: "No questions were added. Check Core linkage and try again.",
        });
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add questions to bank</DialogTitle>
          <DialogDescription>
            Select existing questions from this course to add to{" "}
            <span className="font-medium text-foreground">{bankName || "this bank"}</span>.
            Questions already in the bank cannot be selected again.
          </DialogDescription>
        </DialogHeader>

        <Input
          aria-label="Search questions"
          placeholder="Search by text or id…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          disabled={isLoading}
        />

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-sm font-medium">
              <span>Question type</span>
              <select
                className={filterControlClass}
                value={type}
                onChange={(e) => setType(e.target.value)}
                disabled={isLoading}
              >
                <option value="">All types</option>
                {Object.entries(questionTypeLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm font-medium">
              <span>Difficulty</span>
              <select
                className={filterControlClass}
                value={difficulty}
                onChange={(e) => setDifficulty(e.target.value)}
                disabled={isLoading}
              >
                <option value="">All difficulties</option>
                <option value="easy">Easy</option>
                <option value="medium">Medium</option>
                <option value="hard">Hard</option>
              </select>
            </label>
          </div>
          {topics?.length ? (
            <details className="rounded-md border border-border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">
                Topics ·{" "}
                {selectedTopics.length ? `${selectedTopics.length} selected` : "All topics"}
              </summary>
              <div className="mt-2">
                <BankTopicPicker
                  label="Filter by any selected topic"
                  topics={topics}
                  selected={selectedTopics}
                  onChange={setSelectedTopics}
                  disabled={isLoading}
                />
              </div>
            </details>
          ) : topics === null ? (
            <p className="text-sm text-muted-foreground">Topic filters are unavailable.</p>
          ) : null}
          {hasFilters && (
            <Button type="button" variant="ghost" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>

        <div className="max-h-72 overflow-y-auto rounded-md border border-border">
          {isLoading ? (
            <p className="p-4 text-sm text-muted-foreground">Loading questions…</p>
          ) : loadError ? (
            <p className="p-4 text-sm text-destructive" role="alert">
              {loadError}
            </p>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">
              No questions match your search or filters.
            </p>
          ) : (
            <ul className="divide-y divide-border" data-testid="add-to-bank-question-list">
              {filtered.map((q) => {
                const alreadyInBank = memberIds.has(q.id);
                const checked = selectedQuestions.has(q.id);
                return (
                  <li key={q.id}>
                    <label
                      className={`flex items-start gap-3 px-3 py-2.5 ${
                        alreadyInBank
                          ? "cursor-not-allowed opacity-60"
                          : "cursor-pointer hover:bg-muted/50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={alreadyInBank || checked}
                        disabled={alreadyInBank}
                        onChange={() => toggle(q.id)}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2 text-sm font-medium leading-snug">
                          #{q.id} · {questionTypeLabels[q.type] ?? q.type}
                          {alreadyInBank && <Badge variant="secondary">In Bank</Badge>}
                        </span>
                        <span className="mt-0.5 block text-sm text-muted-foreground line-clamp-2">
                          {questionLabel(q)}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void handleAdd()}
            disabled={isSaving || selectedQuestions.size === 0 || !courseId || !bankId}
            data-testid="add-to-bank-confirm"
          >
            {isSaving
              ? "Adding…"
              : `Add ${selectedQuestions.size || ""} question${selectedQuestions.size === 1 ? "" : "s"}`.trim()}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
