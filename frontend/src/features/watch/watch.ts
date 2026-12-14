import { createHostChannel, isObj } from '@/features/room/hostChannel';

/** The only embed origin the CSP allows (YouTube's privacy-enhanced mode). */
export const EMBED_ORIGIN = 'https://www.youtube-nocookie.com';

export interface Watch {
  video: string; // YouTube video id
  playing: boolean;
  pos: number; // seconds into the video when the host sent this
}

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAX_POS = 7 * 24 * 3600;

export const watchChannel = createHostChannel<{ watch: Watch | null }>(
  'lamma.watch',
  { watch: null },
  (v) => {
    if (!isObj(v)) return null;
    if (v.watch === null) return { watch: null };
    const w = parseWatch(v.watch);
    return w ? { watch: w } : null;
  },
);

export function parseWatch(v: unknown): Watch | null {
  if (!isObj(v)) return null;
  const { video, playing, pos } = v;
  if (typeof video !== 'string' || !VIDEO_ID.test(video) || typeof playing !== 'boolean') {
    return null;
  }
  if (typeof pos !== 'number' || !Number.isFinite(pos) || pos < 0 || pos > MAX_POS) return null;
  return { video, playing, pos };
}

const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);

/** Finds the video id in a YouTube link (watch, youtu.be, shorts, live, embed). */
export function youTubeId(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  let id: string | null | undefined = null;
  if (url.hostname === 'youtu.be') id = url.pathname.split('/')[1];
  else if (HOSTS.has(url.hostname)) {
    const [, kind, rest] = url.pathname.split('/');
    id =
      kind === 'watch'
        ? url.searchParams.get('v')
        : ['shorts', 'live', 'embed'].includes(kind ?? '')
          ? rest
          : null;
  }
  return id && VIDEO_ID.test(id) ? id : null;
}

/** Where playback should be `elapsedMs` after a state was received. */
export const expectedPos = (w: Watch, elapsedMs: number) =>
  w.playing ? w.pos + elapsedMs / 1000 : w.pos;

export const watchHost = {
  start: (video: string) => watchChannel.set({ watch: { video, playing: false, pos: 0 } }),
  update: (playing: boolean, pos: number) => {
    const w = watchChannel.get().watch;
    if (w) watchChannel.set({ watch: { ...w, playing, pos: Math.max(0, pos) } });
  },
  stop: () => watchChannel.set({ watch: null }),
};
