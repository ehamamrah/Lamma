import { create } from 'zustand';
import { createHostChannel, isId, isObj } from '@/features/room/hostChannel';

/** Whom the host put in the spotlight for everyone (null: nobody). */
export const spotlightChannel = createHostChannel<{ id: string | null }>(
  'lamma.spotlight',
  { id: null },
  (v) => (isObj(v) && (v.id === null || isId(v.id)) ? { id: v.id } : null),
);

export const spotlightHost = {
  toggle: (id: string) =>
    spotlightChannel.set({ id: spotlightChannel.get().id === id ? null : id }),
  clear: () => spotlightChannel.get().id !== null && spotlightChannel.set({ id: null }),
};

export type Layout = 'grid' | 'speaker';
const KEY = 'lamma.layout';

/** This device's layout choice (remembered). */
export const useLayoutPref = create<{ layout: Layout; toggle: () => void }>()((set, get) => ({
  layout: read(),
  toggle: () => {
    const layout: Layout = get().layout === 'grid' ? 'speaker' : 'grid';
    try {
      localStorage.setItem(KEY, layout);
    } catch {
      // storage blocked: keep it for this visit
    }
    set({ layout });
  },
}));

function read(): Layout {
  try {
    return localStorage.getItem(KEY) === 'speaker' ? 'speaker' : 'grid';
  } catch {
    return 'grid';
  }
}

/**
 * Picks whom speaker view shows. The view switches at most once per
 * `holdMs`, so quick back-and-forth doesn't make it jump around; in silence
 * it stays on the last speaker.
 */
export function nextFocus(
  current: { id: string | null; since: number },
  loudest: string | null,
  now: number,
  holdMs = 1_200,
): { id: string | null; since: number } {
  if (!loudest || loudest === current.id) return current.id ? current : { id: null, since: now };
  if (!current.id) return { id: loudest, since: now };
  return now - current.since >= holdMs ? { id: loudest, since: now } : current;
}
