import { createHostChannel, isIdList, isObj } from '@/features/room/hostChannel';

/** Raised hands, in the order they went up. The host keeps the queue. */
export interface HandsState {
  queue: string[];
}

export const MAX_HANDS = 300;
export const HAND_TOPIC = 'lamma.hand'; // guest → host: raise / lower

export const handsChannel = createHostChannel<HandsState>('lamma.hands', { queue: [] }, (v) =>
  isObj(v) && isIdList(v.queue, MAX_HANDS) ? { queue: [...new Set(v.queue)] } : null,
);

export type HandMsg = { t: 'raise' } | { t: 'lower' };

export function parseHandMsg(v: unknown): HandMsg | null {
  if (!isObj(v)) return null;
  return v.t === 'raise' || v.t === 'lower' ? { t: v.t } : null;
}

/** Pure queue operations; raising twice keeps the original place. */
export function raise(queue: string[], id: string): string[] {
  return queue.includes(id) || queue.length >= MAX_HANDS ? queue : [...queue, id];
}

export const lower = (queue: string[], id: string) =>
  queue.includes(id) ? queue.filter((x) => x !== id) : queue;

/** Host-side decisions; the channel broadcasts every change. */
export const handsHost = {
  raise: (id: string) => update((q) => raise(q, id)),
  lower: (id: string) => update((q) => lower(q, id)),
  next: () => update((q) => q.slice(1)),
  clear: () => update(() => []),
};

function update(fn: (queue: string[]) => string[]) {
  const queue = handsChannel.get().queue;
  const next = fn(queue);
  if (next !== queue && (next.length > 0 || queue.length > 0)) handsChannel.set({ queue: next });
}
