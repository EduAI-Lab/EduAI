import { useState } from "react";
import { Spinner } from "@eduai/ui";

import { authClient } from "~/lib/auth/client";
import { Button, Input, Label } from "@eduai/ui";
import { SettingsActions, SettingsNote, SettingsRow, SettingsSection } from "./settings-rows";

export function ChangePasswordSettings() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const mismatch = confirm.length > 0 && next !== confirm;
  const canSubmit = current.trim() && next.trim() && next === confirm && !saving;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSuccess(false);
    try {
      const res = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: false,
      });
      if (res.error) {
        setError(res.error.message ?? "Could not change your password. Please try again.");
        return;
      }
      setSuccess(true);
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch {
      setError("Could not change your password. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void handleSubmit(e)}>
      <SettingsSection
        title="Change password"
        description="Must be at least 8 characters with upper and lower case letters, numbers, and symbols — or a passphrase of at least 16 characters. Passwords expire annually and cannot be reused."
      >
        {error && (
          <SettingsNote>
            <p className="text-destructive" role="alert">
              {error}
            </p>
          </SettingsNote>
        )}
        {success && (
          <SettingsNote>
            <p className="text-green-600 dark:text-green-500" role="status">
              Password changed successfully.
            </p>
          </SettingsNote>
        )}
        <SettingsRow label={<Label htmlFor="cp-current">Current password</Label>}>
          <Input
            id="cp-current"
            type="password"
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            autoComplete="current-password"
            disabled={saving}
          />
        </SettingsRow>
        <SettingsRow label={<Label htmlFor="cp-new">New password</Label>}>
          <Input
            id="cp-new"
            type="password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            autoComplete="new-password"
            disabled={saving}
          />
        </SettingsRow>
        <SettingsRow
          label={<Label htmlFor="cp-confirm">Confirm new password</Label>}
          hint={mismatch ? <p className="text-xs text-destructive">Passwords don't match</p> : null}
        >
          <Input
            id="cp-confirm"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            disabled={saving}
            aria-invalid={mismatch}
          />
        </SettingsRow>
        <SettingsActions>
          <Button type="submit" disabled={!canSubmit}>
            {saving ? (
              <>
                <Spinner className="mr-2" />
                Saving…
              </>
            ) : (
              "Change password"
            )}
          </Button>
        </SettingsActions>
      </SettingsSection>
    </form>
  );
}
