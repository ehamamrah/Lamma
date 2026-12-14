import { type FormEvent, useState } from 'react';
import { Alert } from '@/shared/ui/alert';
import { Button } from '@/shared/ui/button';
import { Input } from '@/shared/ui/input';
import { PanelHeader } from '@/features/room/PanelHeader';
import { watchChannel, watchHost, youTubeId } from './watch';

/** Host: paste a YouTube link to watch it together. */
export function WatchPanel({ onClose }: { onClose: () => void }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const watching = watchChannel.use((s) => s.state.watch !== null);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const id = youTubeId(link);
    if (!id) return setError('Paste a YouTube video link.');
    watchHost.start(id);
    setLink('');
    setError(null);
    onClose();
  }

  return (
    <div className="flex h-full flex-col">
      <PanelHeader title="Watch together" onClose={onClose} />
      <form className="flex flex-col gap-3 p-4" onSubmit={onSubmit}>
        {error && <Alert>{error}</Alert>}
        <Input
          aria-label="YouTube link"
          placeholder="https://www.youtube.com/watch?v=…"
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <Button type="submit">{watching ? 'Switch video' : 'Start watching'}</Button>
        {watching && (
          <Button type="button" variant="secondary" onClick={watchHost.stop}>
            Stop watching
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Everyone sees the video in sync. You control play, pause and seeking; the others can mute
          it. Videos play from YouTube&apos;s privacy-enhanced player.
        </p>
      </form>
    </div>
  );
}
