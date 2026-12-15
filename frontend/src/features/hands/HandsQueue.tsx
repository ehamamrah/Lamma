import { useParticipants } from '@livekit/components-react';
import { RoomEvent } from 'livekit-client';
import { Hand, X } from 'lucide-react';
import { Button } from '@/shared/ui/button';
import { handsChannel, handsHost } from './hands';

const SHOWN = 5;
const NAME_EVENTS = [RoomEvent.ParticipantNameChanged];

/** Raised hands in order, over the stage. The host can lower them. */
export function HandsQueue({ isHost }: { isHost: boolean }) {
  const empty = handsChannel.use((s) => s.state.queue.length === 0);
  return empty ? null : <Queue isHost={isHost} />;
}

/** Mounted only while hands are up, so it follows the room only then. */
function Queue({ isHost }: { isHost: boolean }) {
  const queue = handsChannel.use((s) => s.state.queue);
  const participants = useParticipants({ updateOnlyOn: NAME_EVENTS });
  const nameOf = (id: string) => {
    const p = participants.find((x) => x.identity === id);
    return p?.isLocal ? 'You' : p?.name || 'Guest';
  };

  return (
    <section
      aria-label="Raised hands"
      className="absolute left-3 top-3 z-20 w-56 rounded-xl border border-border bg-card/95 p-2 text-sm shadow-lg"
    >
      <header className="flex items-center gap-2 px-1 pb-1 font-medium">
        <Hand className="size-4 text-amber-500" aria-hidden />
        <span className="flex-1">Hands ({queue.length})</span>
        {isHost && (
          <Button size="sm" variant="secondary" className="h-7" onClick={handsHost.next}>
            Next
          </Button>
        )}
      </header>
      <ol className="flex flex-col">
        {queue.slice(0, SHOWN).map((id, i) => (
          <li key={id} className="flex items-center gap-2 rounded px-1 py-0.5">
            <span className="w-4 text-right text-muted-foreground">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{nameOf(id)}</span>
            {isHost && (
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-1.5"
                aria-label={`Lower ${nameOf(id)}'s hand`}
                onClick={() => handsHost.lower(id)}
              >
                <X />
              </Button>
            )}
          </li>
        ))}
      </ol>
      {queue.length > SHOWN && (
        <p className="px-1 text-xs text-muted-foreground">and {queue.length - SHOWN} more</p>
      )}
    </section>
  );
}
