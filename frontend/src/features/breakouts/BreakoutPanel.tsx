import { useParticipants, useRoomContext } from '@livekit/components-react';
import { RoomEvent } from 'livekit-client';
import { Shuffle } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { PanelHeader } from '@/features/room/PanelHeader';
import {
  BREAKOUT_LIMITS,
  autoAssign,
  breakoutChannel,
  breakoutHost,
  defaultRooms,
  roomName,
} from './breakouts';

const NAME_EVENTS = [RoomEvent.ParticipantNameChanged];

/** Host: set up rooms, assign people, open, visit and close them. */
export function BreakoutPanel({ onClose }: { onClose: () => void }) {
  const b = breakoutChannel.use((s) => s.state);
  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Breakout rooms" onClose={onClose} />
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        {b.rooms.length === 0 ? <Setup /> : <Rooms />}
        <p className="text-xs text-muted-foreground">
          Each room hears and sees only its own members; LiveKit enforces this for every
          person&apos;s camera, microphone and screen. Chat, polls and raised hands still reach
          everyone.
        </p>
      </div>
    </div>
  );
}

function Setup() {
  const [count, setCount] = useState(2);
  const others = useOthers();
  const create = (auto: boolean) => {
    const rooms = defaultRooms(count);
    breakoutHost.draft(rooms, auto ? autoAssign(others, count) : {});
  };
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-3 text-sm">
        <span className="flex-1">Number of rooms</span>
        <Input
          type="number"
          className="w-20"
          min={BREAKOUT_LIMITS.minRooms}
          max={BREAKOUT_LIMITS.maxRooms}
          value={count}
          onChange={(e) =>
            setCount(
              Math.min(
                BREAKOUT_LIMITS.maxRooms,
                Math.max(BREAKOUT_LIMITS.minRooms, Number(e.target.value) || 2),
              ),
            )
          }
        />
      </label>
      <Button onClick={() => create(true)}>
        <Shuffle /> Assign automatically
      </Button>
      <Button variant="secondary" onClick={() => create(false)}>
        Assign manually
      </Button>
    </div>
  );
}

function Rooms() {
  const b = breakoutChannel.use((s) => s.state);
  const people = useParticipants({ updateOnlyOn: NAME_EVENTS });
  const room = useRoomContext();
  const me = room.localParticipant.identity;
  const groups = [0, ...b.rooms.map((_, i) => i + 1)];
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {people.map((p) => (
          <li key={p.identity} className="flex items-center gap-2 px-3 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{p.isLocal ? 'You' : p.name || 'Guest'}</span>
            <select
              aria-label={`Room for ${p.isLocal ? 'you' : p.name || 'guest'}`}
              className="h-8 rounded-md border border-border bg-background px-2 text-sm"
              value={b.assign[p.identity] ?? 0}
              onChange={(e) => breakoutHost.move(p.identity, Number(e.target.value))}
            >
              {groups.map((g) => (
                <option key={g} value={g}>
                  {roomName(b, g)}
                </option>
              ))}
            </select>
          </li>
        ))}
      </ul>
      {b.open ? (
        <>
          <p className="text-sm text-muted-foreground">
            Rooms are open. Move yourself to visit a room ({roomName(b, b.assign[me] ?? 0)} now).
          </p>
          {b.closesIn === null ? (
            <Button variant="secondary" onClick={() => breakoutHost.closeIn(60)}>
              Close in 1 minute
            </Button>
          ) : null}
          <Button variant="destructive" onClick={breakoutHost.close}>
            Close all rooms now
          </Button>
        </>
      ) : (
        <>
          <Button onClick={breakoutHost.open}>Open rooms</Button>
          <Button variant="ghost" onClick={breakoutHost.close}>
            Cancel
          </Button>
        </>
      )}
    </div>
  );
}

/** Everyone else in the meeting (the host stays in the main room by default). */
function useOthers(): string[] {
  return useParticipants({ updateOnlyOn: NAME_EVENTS })
    .filter((p) => !p.isLocal)
    .map((p) => p.identity);
}
