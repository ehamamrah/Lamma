import { BarChart3, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/shared/ui/button';
import { cn } from '@/shared/lib/utils';
import { pollChannel, pollHost, useMyVotes } from './polls';
import { useVote } from './usePolls';

/** The current poll, over the stage: vote, watch results, host closes it. */
export function PollCard({ isHost }: { isHost: boolean }) {
  const poll = pollChannel.use((s) => s.state.poll);
  const mine = useMyVotes((s) => (poll ? s.votes[poll.id] : undefined));
  const vote = useVote(isHost);
  const [collapsed, setCollapsed] = useState(false);
  if (!poll) return null;
  const total = poll.counts.reduce((a, b) => a + b, 0);

  return (
    <section
      aria-label="Poll"
      className="absolute right-3 top-3 z-20 w-72 max-w-[calc(100%-1.5rem)] rounded-xl border border-border bg-card/95 p-3 text-sm shadow-lg"
    >
      <header className="flex items-start gap-2">
        <BarChart3 className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
        <h3 className="min-w-0 flex-1 break-words font-medium">{poll.question}</h3>
        <Button
          size="sm"
          variant="ghost"
          className="h-6 px-1"
          aria-label={collapsed ? 'Show poll' : 'Hide poll'}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <ChevronDown /> : <ChevronUp />}
        </Button>
      </header>
      {!collapsed && (
        <>
          <ul className="mt-2 flex flex-col gap-1.5">
            {poll.options.map((o, i) => {
              const pct = total ? Math.round((poll.counts[i]! / total) * 100) : 0;
              return (
                <li key={i}>
                  <button
                    type="button"
                    disabled={!poll.open}
                    aria-pressed={mine === i}
                    onClick={() => vote(poll.id, i)}
                    className={cn(
                      'relative w-full overflow-hidden rounded-lg border px-2.5 py-1.5 text-left disabled:cursor-default',
                      mine === i ? 'border-primary' : 'border-border hover:bg-muted',
                    )}
                  >
                    <span
                      className="absolute inset-y-0 left-0 bg-primary/15 transition-[width]"
                      style={{ width: `${pct}%` }}
                      aria-hidden
                    />
                    <span className="relative flex gap-2">
                      <span className="min-w-0 flex-1 break-words">{o}</span>
                      <span className="tabular-nums text-muted-foreground">{pct}%</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <footer className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="flex-1">
              {total} {total === 1 ? 'vote' : 'votes'}
              {!poll.open && ' · Closed'}
            </span>
            {isHost && poll.open && (
              <Button size="sm" variant="secondary" className="h-7" onClick={pollHost.close}>
                End poll
              </Button>
            )}
            {isHost && (
              <Button size="sm" variant="ghost" className="h-7" onClick={pollHost.remove}>
                Remove
              </Button>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
