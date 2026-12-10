/**
 * Add or edit bank memberships for a question and all its variants.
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

export type BankMembershipAction = "add" | "edit";

interface MoveQuestionToBankDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: BankMembershipAction;
  courseId: number;
  questionId: number;
  banks: QuestionBank[];
  banksLoading?: boolean;
  banksError?: string | null;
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
  banksLoading = false,
  banksError,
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
  const holdsQuestion = (bankId: string) => memberBankIds.includes(bankId);
  const selectable = banks.filter((bank) => !holdsQuestion(bank.id));
  const target = selectable.find((bank) => bank.id === targetBankId) ?? null;

  const cannotSave =
    isSaving ||
    banksLoading ||
    Boolean(banksError) ||
    (isEdit ? !membershipReady || selectedBankIds.length === 0 : !target);
  const handleConfirm = async () => {
    if (cannotSave) return;
    setIsSaving(true);
    setError(null);
    try {
      if (isEdit) {
        // Apply only the changes made in this dialog to the latest memberships.
        const current = await questionBankService.listBankIdsForQuestion(courseId, questionId);
        const additions = selectedBankIds.filter((id) => !memberBankIds.includes(id));
        const removals = memberBankIds.filter((id) => !selectedBankIds.includes(id));
        const remaining = current.filter((id) => !removals.includes(id));
        const next = [...new Set([...remaining, ...additions])];
        if (!next.length) {
          setMemberBankIds(current);
          setSelectedBankIds([]);
          setError("Bank memberships changed. Select a bank to continue.");
          return;
        }
        for (const bankId of additions) {
          if (!current.includes(bankId)) {
            try {
              await questionBankService.addQuestionToBank(courseId, bankId, questionId);
            } catch (err) {
              if (!isAxiosError(err) || err.response?.status !== 409) throw err;
            }
          }
          setMemberBankIds((ids) => [...ids, bankId]);
        }
        for (const bankId of removals) {
          if (current.includes(bankId)) {
            await questionBankService.removeQuestionFromBank(courseId, bankId, questionId);
          }
          setMemberBankIds((ids) => ids.filter((id) => id !== bankId));
        }
        onEdited?.(next);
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
          <DialogTitle>{isEdit ? "Edit banks" : "Add to bank"}</DialogTitle>
          <DialogDescription>
            {isEdit
              ? `Select every bank that should contain question #${questionId} and all its variants.`
              : `Adds question #${questionId} and all its variants. It stays in its current banks.`}
          </DialogDescription>
        </DialogHeader>

        {banksError ? (
          <Alert variant="destructive">
            <AlertDescription>Could not load course banks. {banksError}</AlertDescription>
          </Alert>
        ) : banksLoading ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading course banks…
          </p>
        ) : isEdit ? (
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
        ) : banks.length === 0 ? (
          <p className="text-sm text-muted-foreground">Create a bank on the Banks tab first.</p>
        ) : (
          <>
            <Select value={targetBankId} onValueChange={setTargetBankId} disabled={isSaving}>
              <SelectTrigger aria-label="Target bank">
                <SelectValue placeholder="Choose a bank" />
              </SelectTrigger>
              <SelectContent>
                {banks.map((bank) => {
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
                This question is already in every bank.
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
          <Button onClick={() => void handleConfirm()} disabled={cannotSave}>
            {isSaving ? "Saving…" : isEdit ? "Save banks" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
