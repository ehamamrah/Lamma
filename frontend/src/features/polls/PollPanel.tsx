import { Plus, X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Alert } from '@/shared/ui/alert';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { PanelHeader } from '@/features/room/PanelHeader';
import { POLL_LIMITS, draftPoll, pollChannel, pollHost } from './polls';

/** Host: write a question with 2–6 answers and start the poll. */
export function PollPanel({ onClose }: { onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const running = pollChannel.use((s) => s.state.poll?.open ?? false);
  const valid = draftPoll(question, options) !== null;
  const setOption = (i: number, v: string) => setOptions(options.map((o, j) => (j === i ? v : o)));

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!pollHost.start(question, options)) return;
    setQuestion('');
    setOptions(['', '']);
    onClose();
  }

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="New poll" onClose={onClose} />
      <form className="flex flex-col gap-3 overflow-y-auto p-4" onSubmit={onSubmit}>
        {running && <Alert>Starting a new poll replaces the one that is running.</Alert>}
        <Input
          aria-label="Question"
          placeholder="Ask a question"
          maxLength={POLL_LIMITS.question}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        {options.map((o, i) => (
          <div key={i} className="flex gap-2">
            <Input
              aria-label={`Answer ${i + 1}`}
              placeholder={`Answer ${i + 1}`}
              maxLength={POLL_LIMITS.option}
              value={o}
              onChange={(e) => setOption(i, e.target.value)}
            />
            {options.length > POLL_LIMITS.minOptions && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={`Remove answer ${i + 1}`}
                onClick={() => setOptions(options.filter((_, j) => j !== i))}
              >
                <X />
              </Button>
            )}
          </div>
        ))}
        {options.length < POLL_LIMITS.maxOptions && (
          <Button type="button" variant="ghost" onClick={() => setOptions([...options, ''])}>
            <Plus /> Add answer
          </Button>
        )}
        <Button type="submit" disabled={!valid}>
          Start poll
        </Button>
        <p className="text-xs text-muted-foreground">
          Everyone sees the totals live. Who voted for what stays in your browser.
        </p>
      </form>
    </div>
  );
}
