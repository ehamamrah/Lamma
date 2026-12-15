import { useParticipants } from '@livekit/components-react';
import { type Participant, RoomEvent } from 'livekit-client';
import { EllipsisVertical, MicOff, Star, VolumeX } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '@/shared/api/client';
import { api } from '@/shared/api/meetings';
import type { Role } from '@/shared/api/types';
import { Alert } from '@/shared/ui/alert';
import { Badge } from '@/shared/ui/badge';
import { Button } from '@/shared/ui/button';
import { useCollabStore } from '@/stores/collab';
import { useMeetingStore } from '@/stores/meeting';
import { PanelHeader } from '@/features/room/PanelHeader';
import { knownRole } from '@/features/room/participant';
import { handsChannel } from '@/features/hands/hands';
import { spotlightChannel, spotlightHost } from '@/features/spotlight/spotlight';
import { breakoutChannel, groupOf, roomName } from '@/features/breakouts/breakouts';

const ROLE_LABEL: Partial<Record<Role, string>> = { host: 'Host', cohost: 'Co-host' };

// What a row shows: not who is speaking or how good their connection is.
const ROW_EVENTS = [
  RoomEvent.ParticipantNameChanged,
  RoomEvent.ParticipantMetadataChanged,
  RoomEvent.TrackMuted,
  RoomEvent.TrackUnmuted,
  RoomEvent.TrackPublished,
  RoomEvent.TrackUnpublished,
];

export function ParticipantsPanel({ code, onClose }: { code: string; onClose: () => void }) {
  const participants = useParticipants({ updateOnlyOn: ROW_EVENTS });
  const myRole = useMeetingStore((s) => s.me?.role);
  const [error, setErrorText] = useState<string | null>(null);
  const act = (p: Promise<unknown>) =>
    p.then(
      () => setErrorText(null),
      (err: unknown) => setErrorText(errorMessage(err)),
    );

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title={`People (${participants.length})`} onClose={onClose} />
      {error && <Alert className="m-3">{error}</Alert>}
      <ul className="flex flex-col divide-y divide-border overflow-y-auto">
        {participants.map((p) => (
          <Row key={p.identity} p={p} code={code} myRole={myRole} act={act} />
        ))}
      </ul>
    </div>
  );
}

interface RowProps {
  p: Participant;
  code: string;
  myRole?: Role;
  act: (p: Promise<unknown>) => void;
}

function Row({ p, code, myRole, act }: RowProps) {
  const place = handsChannel.use((s) => s.state.queue.indexOf(p.identity)) + 1;
  const spotlight = spotlightChannel.use((s) => s.state.id);
  const breakouts = breakoutChannel.use((s) => s.state);
  const role = knownRole(p) ?? 'guest';
  const isHost = myRole === 'host';
  // The API enforces the same rules: co-hosts moderate guests only.
  const canModerate = !p.isLocal && (isHost || (myRole === 'cohost' && role === 'guest'));
  const lit = spotlight === p.identity;

  return (
    <li className="flex items-center gap-1.5 px-4 py-2.5">
      <span className="min-w-0 flex-1 truncate text-sm">
        {p.name || 'Guest'} {p.isLocal && <span className="text-muted-foreground">(you)</span>}
        {breakouts.open && (
          <span className="block text-xs text-muted-foreground">
            {roomName(breakouts, groupOf(breakouts, p.identity))}
          </span>
        )}
      </span>
      {place > 0 && (
        <span role="img" aria-label={`Hand raised, #${place}`}>
          ✋{place}
        </span>
      )}
      {ROLE_LABEL[role] && <Badge>{ROLE_LABEL[role]}</Badge>}
      {!p.isMicrophoneEnabled && (
        <MicOff className="size-4 text-muted-foreground" aria-label="Muted" />
      )}
      {isHost ? (
        <Button
          variant="ghost"
          size="icon"
          aria-label={lit ? 'Remove spotlight' : 'Spotlight for everyone'}
          aria-pressed={lit}
          title="Spotlight"
          onClick={() => spotlightHost.toggle(p.identity)}
        >
          <Star className={lit ? 'fill-current text-amber-500' : ''} />
        </Button>
      ) : (
        lit && <Star className="size-4 fill-current text-amber-500" aria-label="Spotlighted" />
      )}
      {canModerate && (
        <Button
          variant="ghost"
          size="icon"
          aria-label="Mute microphone"
          title="Mute"
          onClick={() => act(api.host.mute(code, p.identity, 'microphone'))}
        >
          <VolumeX />
        </Button>
      )}
      {canModerate && <RowMenu p={p} code={code} role={role} isHost={isHost} act={act} />}
    </li>
  );
}

interface MenuProps {
  p: Participant;
  code: string;
  role: Role;
  isHost: boolean;
  act: (p: Promise<unknown>) => void;
}

/** Remove, and for the host: co-host and host hand-over. */
function RowMenu({ p, code, role, isHost, act }: MenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const recording = useCollabStore((s) => s.host.recording);
  const name = p.name || 'this participant';
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const items: { label: string; onClick: () => void; disabled?: string; danger?: boolean }[] = [];
  if (isHost) {
    items.push({
      label: role === 'cohost' ? 'Remove as co-host' : 'Make co-host',
      onClick: () =>
        act(api.host.setRole(code, p.identity, role === 'cohost' ? 'guest' : 'cohost')),
    });
    items.push({
      label: 'Make host',
      // Recording runs in the host's browser: hand over only when stopped.
      disabled: recording ? 'Stop recording first' : undefined,
      onClick: () => {
        if (confirm(`Make ${name} the host? You will become a co-host.`)) {
          act(api.host.makeHost(code, p.identity));
        }
      },
    });
  }
  items.push({
    label: 'Remove from meeting',
    danger: true,
    onClick: () => {
      if (confirm(`Remove ${name} from the meeting?`)) act(api.host.remove(code, p.identity));
    },
  });

  return (
    <div ref={ref} className="relative">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`More actions for ${name}`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <EllipsisVertical />
      </Button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-30 mt-1 w-48 rounded-lg border border-border bg-card p-1 shadow-lg"
        >
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={!!it.disabled}
              title={it.disabled}
              className={`w-full rounded px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50 ${it.danger ? 'text-destructive' : ''}`}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
