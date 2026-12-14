import { DoorOpen } from 'lucide-react';
import { breakoutChannel, roomName } from './breakouts';
import { useCountdown, useMyGroup } from './useBreakouts';

/** While breakout rooms are open: which room I'm in, and the countdown. */
export function BreakoutBanner() {
  const b = breakoutChannel.use((s) => s.state);
  const group = useMyGroup();
  const left = useCountdown();
  if (!b.open) return null;
  return (
    <div
      role="status"
      className="absolute left-1/2 top-3 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-full border border-border bg-card/95 px-4 py-1.5 text-sm shadow-lg"
    >
      <DoorOpen className="size-4 shrink-0 text-primary" aria-hidden />
      <span className="truncate font-medium">{roomName(b, group)}</span>
      {left !== null && (
        <span className="tabular-nums text-muted-foreground">
          · closing in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
        </span>
      )}
    </div>
  );
}
