import { createHostChannel, isId, isObj, isText } from '@/features/room/hostChannel';

export const BREAKOUT_LIMITS = { minRooms: 2, maxRooms: 20, name: 40, people: 300 };
const MAX_CLOSE_IN = 15 * 60;

/**
 * Breakout rooms. Group 0 is the main room; people not assigned stay there.
 * `closesIn` is seconds left when the host sent the state (clocks differ
 * between devices, so receivers count down from when they got it).
 */
export interface Breakouts {
  open: boolean;
  rooms: string[];
  assign: Record<string, number>;
  closesIn: number | null;
}

export const CLOSED: Breakouts = { open: false, rooms: [], assign: {}, closesIn: null };

export const breakoutChannel = createHostChannel<Breakouts>(
  'lamma.breakouts',
  CLOSED,
  parseBreakouts,
);

export function parseBreakouts(v: unknown): Breakouts | null {
  if (!isObj(v) || typeof v.open !== 'boolean' || !Array.isArray(v.rooms) || !isObj(v.assign)) {
    return null;
  }
  const { maxRooms, name, people } = BREAKOUT_LIMITS;
  if (v.rooms.length > maxRooms || !v.rooms.every((r) => isText(r, name))) return null;
  const rooms = v.rooms as string[];
  const entries = Object.entries(v.assign);
  const valid = (g: unknown) =>
    Number.isInteger(g) && (g as number) >= 0 && (g as number) <= rooms.length;
  if (entries.length > people || !entries.every(([id, g]) => isId(id) && valid(g))) return null;
  const closesIn = v.closesIn ?? null;
  const okClose =
    closesIn === null ||
    (typeof closesIn === 'number' &&
      Number.isInteger(closesIn) &&
      closesIn >= 0 &&
      closesIn <= MAX_CLOSE_IN);
  if (!okClose) return null;
  return {
    open: v.open,
    rooms,
    assign: Object.fromEntries(entries) as Record<string, number>,
    closesIn: closesIn as number | null,
  };
}

/** Which group someone is in (0 = main room). */
export const groupOf = (b: Breakouts, identity: string) => (b.open ? (b.assign[identity] ?? 0) : 0);

export const roomName = (b: Breakouts, group: number) =>
  group === 0 ? 'Main room' : (b.rooms[group - 1] ?? `Room ${group}`);

export const defaultRooms = (n: number) => Array.from({ length: n }, (_, i) => `Room ${i + 1}`);

/** Spreads people evenly over `rooms` groups (1..rooms), in random order. */
export function autoAssign(
  ids: string[],
  rooms: number,
  random = Math.random,
): Record<string, number> {
  const shuffled = [...ids];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  return Object.fromEntries(shuffled.map((id, i) => [id, (i % rooms) + 1]));
}

// The host's own deadline; every broadcast carries the seconds left then.
let deadline: number | null = null;

function set(patch: Partial<Breakouts>) {
  const closesIn =
    deadline === null ? null : Math.max(0, Math.ceil((deadline - performance.now()) / 1000));
  breakoutChannel.set({ ...breakoutChannel.get(), ...patch, closesIn });
}

/** Host-side decisions; the channel broadcasts every change. */
export const breakoutHost = {
  /** Draft rooms (not open yet): names and assignments can still change. */
  draft: (rooms: string[], assign: Record<string, number>) => set({ rooms, assign }),
  move: (identity: string, group: number) => {
    const assign = { ...breakoutChannel.get().assign };
    if (group === 0) delete assign[identity];
    else assign[identity] = group;
    set({ assign });
  },
  open: () => {
    deadline = null;
    set({ open: true });
  },
  closeIn: (seconds: number) => {
    deadline = performance.now() + seconds * 1000;
    set({});
  },
  close: () => {
    deadline = null;
    breakoutChannel.set(CLOSED);
  },
};
