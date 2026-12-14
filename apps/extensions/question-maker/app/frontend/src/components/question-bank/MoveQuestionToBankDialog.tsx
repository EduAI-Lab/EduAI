/**
 * Edit bank memberships for a question and all its variants.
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
} from "@eduai/ui";
import { questionBankService, type QuestionBank } from "../../services/questionBankService";

interface MoveQuestionToBankDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  courseId: number;
  questionId: number;
  banks: QuestionBank[];
  banksLoading?: boolean;
  banksError?: string | null;
  onEdited?: (bankIds: string[]) => void;
}

export function MoveQuestionToBankDialog({
  open,
  onOpenChange,
  courseId,
  questionId,
  banks,
  banksLoading = false,
  banksError,
  onEdited,
}: MoveQuestionToBankDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [membershipReady, setMembershipReady] = useState(false);
  const [memberBankIds, setMemberBankIds] = useState<string[]>([]);

  useEffect(() => {
    if (!open) return;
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
        setError("Could not load the current banks. Close this dialog and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, questionId, courseId]);

  const cannotSave =
    isSaving ||
    banksLoading ||
    Boolean(banksError) ||
    !membershipReady ||
    selectedBankIds.length === 0;
  const handleConfirm = async () => {
    if (cannotSave) return;
    setIsSaving(true);
    setError(null);
    try {
      const current = await questionBankService.listBankIdsForQuestion(courseId, questionId);
      const currentIds = new Set(current);
      const membershipChanged =
        current.length !== memberBankIds.length || memberBankIds.some((id) => !currentIds.has(id));
      if (membershipChanged) {
        setMemberBankIds(current);
        setSelectedBankIds(current);
        setError(
          "Bank memberships changed while you were editing. Review the updated selections and save again.",
        );
        return;
      }

      // Apply only the changes made in this dialog after confirming its baseline is current.
      const additions = selectedBankIds.filter((id) => !memberBankIds.includes(id));
      const removals = memberBankIds.filter((id) => !selectedBankIds.includes(id));
      const next = [
        ...new Set([...memberBankIds.filter((id) => !removals.includes(id)), ...additions]),
      ];
      for (const bankId of additions) {
        try {
          await questionBankService.addQuestionToBank(courseId, bankId, questionId);
        } catch (err) {
          if (!isAxiosError(err) || err.response?.status !== 409) throw err;
        }
        setMemberBankIds((ids) => [...ids, bankId]);
      }
      for (const bankId of removals) {
        await questionBankService.removeQuestionFromBank(courseId, bankId, questionId);
        setMemberBankIds((ids) => ids.filter((id) => id !== bankId));
      }
      onEdited?.(next);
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
          <DialogTitle>Edit banks</DialogTitle>
          <DialogDescription>
            {`Select every bank that should contain question #${questionId} and all its variants.`}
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
        ) : membershipReady ? (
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
              <p className="text-sm text-muted-foreground">Create a bank on the Banks tab first.</p>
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
            {isSaving ? "Saving…" : "Save banks"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
