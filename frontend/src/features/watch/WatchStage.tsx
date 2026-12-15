import { Volume2, VolumeX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/shared/ui/button';
import { EmbedPlayer } from './player';
import { EMBED_ORIGIN, type Watch, expectedPos, watchChannel, watchHost } from './watch';

const HEARTBEAT_MS = 5_000;
const SEEK_SLACK = 2; // seconds of drift before we seek
// Each seek refills the buffer; on a slow network, seeking again before that
// is done would download forever and never play.
const SEEK_EVERY_MS = 4_000;

/** The shared video. The host's own player drives everyone else's. */
export function WatchStage({ isHost }: { isHost: boolean }) {
  const watch = watchChannel.use((s) => s.state.watch);
  if (!watch) return null;
  return <Player key={watch.video} video={watch.video} isHost={isHost} />;
}

function Player({ video, isHost }: { video: string; isHost: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [player, setPlayer] = useState<EmbedPlayer | null>(null);
  const [muted, setMuted] = useState(false);

  useEffect(() => {
    if (!frame.current) return;
    const p = new EmbedPlayer(frame.current, () => undefined);
    setPlayer(p);
    return () => p.destroy();
  }, []);
  useHostSync(isHost ? player : null);
  const onMutedFallback = useCallback(() => setMuted(true), []);
  const blocked = useGuestSync(isHost ? null : player, onMutedFallback);

  const params = new URLSearchParams({
    enablejsapi: '1',
    origin: window.location.origin,
    playsinline: '1',
    rel: '0',
    controls: isHost ? '1' : '0',
    disablekb: isHost ? '0' : '1',
  });
  const toggleMute = () => {
    player?.command(muted ? 'unMute' : 'mute');
    setMuted(!muted);
  };

  return (
    <div className="relative size-full overflow-hidden rounded-lg bg-black">
      <iframe
        ref={frame}
        title="Watching together"
        src={`${EMBED_ORIGIN}/embed/${video}?${params}`}
        className="size-full"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
        // YouTube refuses embeds without a referrer; this page sends none otherwise.
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation"
      />
      {!isHost && (
        // Guests follow the host: their player only takes the mute button.
        <div className="absolute inset-0" aria-hidden />
      )}
      {!isHost && (
        <div className="absolute bottom-3 right-3 flex items-center gap-2">
          {blocked && muted && (
            <span className="rounded bg-black/70 px-2 py-1 text-xs text-white">Playing muted</span>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute video' : 'Mute video'}
          >
            {muted ? <VolumeX /> : <Volume2 />}
          </Button>
        </div>
      )}
      {isHost && (
        <Button
          size="sm"
          variant="secondary"
          className="absolute right-3 top-3"
          onClick={watchHost.stop}
        >
          Stop watching
        </Button>
      )}
    </div>
  );
}

/** Host: announce play, pause and seeks, plus a heartbeat while playing. */
function useHostSync(player: EmbedPlayer | null) {
  useEffect(() => {
    if (!player) return;
    let sent = { playing: false, pos: 0, at: performance.now() };
    const check = (force: boolean) => {
      const now = performance.now();
      const expected = expectedPos({ video: '', ...sent }, now - sent.at);
      const changed =
        player.playing !== sent.playing || Math.abs(player.time - expected) > SEEK_SLACK;
      const due = player.playing && now - sent.at > HEARTBEAT_MS;
      if (!changed && !due && !force) return;
      sent = { playing: player.playing, pos: player.time, at: now };
      watchHost.update(sent.playing, sent.pos);
    };
    const id = setInterval(() => check(false), 500);
    return () => clearInterval(id);
  }, [player]);
}

/**
 * Guest: follow the host's state, seeking when we drift. If the browser
 * blocks playback with sound, play muted rather than not at all.
 */
function useGuestSync(player: EmbedPlayer | null, onMutedFallback: () => void): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    if (!player) return;
    let state: { w: Watch; at: number } | null = null;
    let wantedSince = 0;
    let soughtAt = -Infinity;
    let mutedOnce = false;
    const take = (w: Watch | null) => {
      state = w ? { w, at: performance.now() } : null;
    };
    take(watchChannel.get().watch);
    const unsubscribe = watchChannel.use.subscribe((s) => take(s.state.watch));
    const sync = () => {
      if (!state) return;
      const now = performance.now();
      const target = expectedPos(state.w, now - state.at);
      if (Math.abs(player.time - target) > SEEK_SLACK && now - soughtAt > SEEK_EVERY_MS) {
        soughtAt = now;
        player.command('seekTo', [target, true]);
      }
      if (state.w.playing && !player.playing) {
        player.command('playVideo');
        wantedSince ||= now;
        if (!mutedOnce && now - wantedSince > 3_000) {
          mutedOnce = true;
          player.command('mute');
          setBlocked(true);
          onMutedFallback();
        }
      } else {
        wantedSince = 0;
        if (!state.w.playing && player.playing) player.command('pauseVideo');
      }
    };
    const id = setInterval(sync, 700);
    return () => {
      clearInterval(id);
      unsubscribe();
    };
  }, [player, onMutedFallback]);
  return blocked;
}
