import { Lock, LockOpen } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import type { SettingsPatch } from '@/shared/api/types';
import { Button } from '@/shared/ui/button';
import { PASSWORD_MAX, PASSWORD_MIN, PasswordInput } from '@/shared/ui/password-input';

interface Props {
  requiresPassword: boolean;
  /** Applies the change; resolves true on success. */
  update: (patch: SettingsPatch) => Promise<boolean>;
}

/**
 * Set, change or remove the meeting password. Changing it never removes
 * anyone already admitted; guests who left are asked for the new one.
 */
export function PasswordSetting({ requiresPassword, update }: Props) {
  const [editing, setEditing] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  async function apply(patch: SettingsPatch) {
    setBusy(true);
    const ok = await update(patch);
    setBusy(false);
    if (ok) {
      setPassword('');
      setEditing(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void apply({ password });
  }

  return (
    <section className="flex flex-col gap-2" aria-label="Meeting password">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          {requiresPassword ? (
            <Lock className="size-4" aria-hidden />
          ) : (
            <LockOpen className="size-4" aria-hidden />
          )}
          {requiresPassword ? 'Private (password on)' : 'No password'}
        </h3>
        {!editing && (
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
            {requiresPassword ? 'Change' : 'Set password'}
          </Button>
        )}
      </div>
      {editing && (
        <form className="flex flex-col gap-2" onSubmit={onSubmit}>
          <PasswordInput
            aria-label="New meeting password"
            required
            minLength={PASSWORD_MIN}
            maxLength={PASSWORD_MAX}
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {PASSWORD_MIN}–{PASSWORD_MAX} characters. People already in the meeting stay; share the
            new password separately from the link.
          </p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={busy}>
              Save
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}
      {requiresPassword && !editing && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (confirm('Remove the password? Anyone with the link can then join.')) {
              void apply({ password: null });
            }
          }}
        >
          Remove password
        </Button>
      )}
    </section>
  );
}
