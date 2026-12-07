/**
 * Target-bank picker for one question (#1762). "move" takes it out of the bank in
 * view; "add" puts it in another bank alongside its current ones. Bank membership is
 * per question, so every variant goes with it.
 */
import { useEffect, useState } from "react";
import { isAxiosError } from "axios";
import {
  Alert,
  AlertDescription,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@eduai/ui";
import { questionBankService, type QuestionBank } from "../../services/questionBankService";

export type BankMembershipAction = "move" | "add" | "edit";

interface MoveQuestionToBankDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: BankMembershipAction;
  courseId: number;
  questionId: number;
  banks: QuestionBank[];
  /** The bank in view — required to move, and never offered as a target. */
  currentBankId?: string | null;
  onSuccess?: (targetBank: QuestionBank) => void;
  onEdited?: (bankIds: string[]) => void;
}

export function MoveQuestionToBankDialog({
  open,
  onOpenChange,
  mode,
  courseId,
  questionId,
  banks,
  currentBankId,
  onSuccess,
  onEdited,
}: MoveQuestionToBankDialogProps) {
  const [targetBankId, setTargetBankId] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [membershipReady, setMembershipReady] = useState(false);
  const [memberBankIds, setMemberBankIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
    setTargetBankId("");
    setError(null);
    setMemberBankIds([]);
    setSelectedBankIds([]);
    setMembershipReady(false);

    let cancelled = false;
    questionBankService
      .listBankIdsForQuestion(courseId, questionId)
      .then((bankIds) => {
        if (cancelled) return;
        setMemberBankIds(bankIds);
        setSelectedBankIds(bankIds);
        setMembershipReady(true);
      })
      .catch(() => {
        if (cancelled) return;
        if (mode === "edit")
          setError("Could not load the current banks. Close this dialog and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, questionId, mode, courseId]);

  const isEdit = mode === "edit";
  const isMove = mode === "move";
  const source = currentBankId;
  const targets = isMove ? banks.filter((bank) => bank.id !== source) : banks;
  const holdsQuestion = (bankId: string) => memberBankIds.includes(bankId);
  const selectable = targets.filter((bank) => !holdsQuestion(bank.id));
  const target = selectable.find((bank) => bank.id === targetBankId) ?? null;

  const handleConfirm = async () => {
    const canEdit = membershipReady && selectedBankIds.length > 0;
    if (isSaving || (isEdit ? !canEdit : !target)) return;
    setIsSaving(true);
    setError(null);
    try {
      if (isEdit) {
        // Re-read on each save so retries only apply memberships still missing or extra.
        const current = await questionBankService.listBankIdsForQuestion(courseId, questionId);
        for (const bankId of selectedBankIds.filter((id) => !current.includes(id))) {
          try {
            await questionBankService.addQuestionToBank(courseId, bankId, questionId);
          } catch (err) {
            if (!isAxiosError(err) || err.response?.status !== 409) throw err;
          }
        }
        for (const bankId of current.filter((id) => !selectedBankIds.includes(id))) {
          await questionBankService.removeQuestionFromBank(courseId, bankId, questionId);
        }
        onEdited?.(selectedBankIds);
      } else if (target && isMove) {
        if (!source) throw new Error("There is no bank to move this question out of.");
        await questionBankService.moveQuestionToBank(courseId, source, questionId, target.id);
      } else if (target) {
        await questionBankService.addQuestionToBank(courseId, target.id, questionId);
      }
      if (!isEdit && target) onSuccess?.(target);
      onOpenChange(false);
    } catch (err) {
      if (isAxiosError<{ error?: string }>(err)) {
        setError(err.response?.data?.error || err.message);
      } else {
        setError(err instanceof Error ? err.message : "Please try again.");
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isSaving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? "Edit banks" : isMove ? "Move to bank" : "Add to bank"}
          </DialogTitle>
          <DialogDescription>
            {isEdit
              ? `Select every bank that should contain question #${questionId} and all its variants.`
              : isMove
                ? `Moves question #${questionId} and all its variants.`
                : `Adds question #${questionId} and all its variants. It stays in its current banks.`}
          </DialogDescription>
        </DialogHeader>

        {isEdit ? (
          membershipReady ? (
            <fieldset disabled={isSaving} className="max-h-64 space-y-2 overflow-y-auto">
              <legend className="mb-2 text-sm font-medium">Question banks</legend>
              {banks.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={banks.every((bank) => selectedBankIds.includes(bank.id))}
                  onClick={() =>
                    setSelectedBankIds((ids) => [
                      ...new Set([...ids, ...banks.map((bank) => bank.id)]),
                    ])
                  }
                >
                  Select all banks
                </Button>
              )}
              {banks.map((bank) => (
                <label key={bank.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={selectedBankIds.includes(bank.id)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedBankIds((ids) =>
                        checked ? [...ids, bank.id] : ids.filter((id) => id !== bank.id),
                      );
                    }}
                  />
                  {bank.name}
                  {bank.isDefault ? " (default)" : ""}
                </label>
              ))}
              {banks.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Create a bank on the Banks tab first.
                </p>
              )}
              {banks.length > 0 && selectedBankIds.length === 0 && (
                <p className="text-sm text-muted-foreground">Select at least one bank.</p>
              )}
            </fieldset>
          ) : (
            !error && (
              <p role="status" className="text-sm text-muted-foreground">
                Loading current banks…
              </p>
            )
          )
        ) : targets.length === 0 ? (
          <p className="text-sm text-muted-foreground">Create a bank on the Banks tab first.</p>
        ) : (
          <>
            <Select value={targetBankId} onValueChange={setTargetBankId} disabled={isSaving}>
              <SelectTrigger aria-label="Target bank">
                <SelectValue placeholder="Choose a bank" />
              </SelectTrigger>
              <SelectContent>
                {targets.map((bank) => {
                  const label = bank.isDefault ? `${bank.name} (default)` : bank.name;
                  const taken = holdsQuestion(bank.id);
                  return (
                    <SelectItem key={bank.id} value={bank.id} disabled={taken}>
                      {taken ? `${label} — already in this bank` : label}
                    </SelectItem>
                  );
                })}
              </SelectContent>
            </Select>
            {selectable.length === 0 && (
              <p className="text-sm text-muted-foreground">
                This question is already in every other bank.
              </p>
            )}
          </>
        )}

        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            onClick={() => void handleConfirm()}
            disabled={
              isSaving || (isEdit ? !membershipReady || selectedBankIds.length === 0 : !target)
            }
          >
            {isSaving ? "Saving…" : isEdit ? "Save banks" : isMove ? "Move" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
