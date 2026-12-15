import { isObj } from '@/features/room/hostChannel';
import { EMBED_ORIGIN } from './watch';

/** YouTube player states reported by the embed. */
export const PLAYING = 1;
export const BUFFERING = 3;
/** About a minute; then YouTube is blocked or unreachable. */
const MAX_TRIES = 150;

/**
 * Drives a YouTube embed through its postMessage interface, so no YouTube
 * script runs in our page (the CSP allows none): only the sandboxed iframe
 * from the privacy-enhanced origin. Messages are accepted only from that
 * origin and that frame.
 */
export class EmbedPlayer {
  time = 0;
  state = -1;
  private listening: ReturnType<typeof setInterval>;

  constructor(
    private frame: HTMLIFrameElement,
    private onUpdate: () => void,
  ) {
    window.addEventListener('message', this.onMessage);
    // The embed starts reporting once we say we are listening; it may not be
    // ready for the first message, so repeat until it answers.
    let tries = 0;
    this.listening = setInterval(() => {
      if (++tries > MAX_TRIES) return clearInterval(this.listening);
      this.post({ event: 'listening', id: 1, channel: 'widget' });
    }, 400);
  }

  get playing() {
    return this.state === PLAYING || this.state === BUFFERING;
  }

  command(func: 'playVideo' | 'pauseVideo' | 'seekTo' | 'mute' | 'unMute', args: unknown[] = []) {
    this.post({ event: 'command', func, args });
  }

  destroy() {
    clearInterval(this.listening);
    window.removeEventListener('message', this.onMessage);
  }

  private post(msg: unknown) {
    this.frame.contentWindow?.postMessage(JSON.stringify(msg), EMBED_ORIGIN);
  }

  private onMessage = (e: MessageEvent) => {
    if (e.origin !== EMBED_ORIGIN || e.source !== this.frame.contentWindow) return;
    const data = parseMessage(e.data);
    if (!data) return;
    clearInterval(this.listening);
    if (data.time !== undefined) this.time = data.time;
    if (data.state !== undefined) this.state = data.state;
    this.onUpdate();
  };
}

/** Picks the current time and player state out of an embed message. */
export function parseMessage(raw: unknown): { time?: number; state?: number } | null {
  let data: unknown = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isObj(data)) return null;
  const out: { time?: number; state?: number } = {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (data.event === 'onStateChange') out.state = num(data.info);
  if (isObj(data.info)) {
    out.time = num(data.info.currentTime);
    out.state = num(data.info.playerState) ?? out.state;
  }
  return out;
}
