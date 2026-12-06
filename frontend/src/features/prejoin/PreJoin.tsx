import { type FormEvent, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Lock } from 'lucide-react';
import { Alert } from '@/shared/ui/alert';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { Card, CardDescription, CardTitle } from '@/shared/ui/card';
import { Field } from '@/shared/ui/field';
import { Input } from '@/shared/ui/input';
import { PASSWORD_MAX, PasswordInput } from '@/shared/ui/password-input';
import { useMeetingStore } from '@/stores/meeting';
import { enterRoom, joinMeeting } from '@/features/meeting/session';
import { DevicePreview } from './DevicePreview';

/** Device preview plus, for new visitors, name and password entry. */
export function PreJoin({ code }: { code: string }) {
  const { meeting, me, stage, error, passwordPrompt } = useMeetingStore(
    useShallow((s) => ({
      meeting: s.meeting,
      me: s.me,
      stage: s.stage,
      error: s.error,
      passwordPrompt: s.passwordPrompt,
    })),
  );
  const [name, setName] = useState(me?.displayName ?? '');
  const [password, setPassword] = useState('');
  const hasSession = me !== null && me.status === 'admitted';
  const busy = stage === 'connecting';
  // New visitors to a private meeting, or anyone the server asked again
  // (e.g. a returning guest after the host changed the password).
  const askPassword = (!me && meeting?.requiresPassword) || passwordPrompt;

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (hasSession && !passwordPrompt) void enterRoom(code);
    else void joinMeeting(code, name, password || undefined);
  }

  return (
    <main className="mx-auto grid min-h-full max-w-5xl content-center items-center gap-4 p-4 md:grid-cols-[3fr_2fr] md:gap-6 md:p-6">
      <DevicePreview />
      <Card>
        <form className="flex flex-col gap-4" onSubmit={onSubmit}>
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>{meeting?.title || 'Ready to join?'}</CardTitle>
              {meeting?.requiresPassword && (
                <Badge className="inline-flex items-center gap-1">
                  <Lock className="size-3" aria-hidden />
                  Private
                </Badge>
              )}
            </div>
            <CardDescription>
              {meeting?.waitingRoom && !hasSession
                ? 'The host will let you in.'
                : 'Check your camera and microphone.'}
            </CardDescription>
          </div>
          <Field id="name" label="Your name">
            <Input
              id="name"
              required
              maxLength={40}
              autoComplete="name"
              value={name}
              disabled={me !== null}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          {askPassword && (
            <Field id="meeting-password" label="Meeting password">
              <PasswordInput
                id="meeting-password"
                required
                maxLength={PASSWORD_MAX}
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          )}
          {meeting?.locked && !me && <Alert>This meeting is locked by the host.</Alert>}
          {error && <Alert>{error}</Alert>}
          <Button type="submit" size="lg" disabled={busy}>
            {busy ? 'Joining…' : joinLabel(hasSession, meeting?.waitingRoom ?? false)}
          </Button>
        </form>
      </Card>
    </main>
  );
}

function joinLabel(hasSession: boolean, waitingRoom: boolean): string {
  if (hasSession) return 'Join now';
  return waitingRoom ? 'Ask to join' : 'Join';
}
