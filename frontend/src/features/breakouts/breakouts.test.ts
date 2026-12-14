import {
  CLOSED,
  autoAssign,
  breakoutHost,
  breakoutChannel,
  groupOf,
  parseBreakouts,
} from './breakouts';

beforeEach(() => breakoutChannel.reset());

test('state is validated', () => {
  const ok = { open: true, rooms: ['A', 'B'], assign: { x: 1, y: 2, z: 0 }, closesIn: 60 };
  expect(parseBreakouts(ok)).toEqual(ok);
  expect(parseBreakouts({ ...ok, assign: { x: 3 } })).toBeNull(); // no such room
  expect(parseBreakouts({ ...ok, assign: { x: 1.5 } })).toBeNull();
  expect(parseBreakouts({ ...ok, rooms: ['x'.repeat(41), 'B'] })).toBeNull();
  expect(parseBreakouts({ ...ok, closesIn: -1 })).toBeNull();
  expect(parseBreakouts({ ...ok, closesIn: undefined })).toEqual({ ...ok, closesIn: null });
});

test('unassigned people and closed rooms mean the main room', () => {
  const b = { open: true, rooms: ['A'], assign: { x: 1 }, closesIn: null };
  expect(groupOf(b, 'x')).toBe(1);
  expect(groupOf(b, 'late-joiner')).toBe(0);
  expect(groupOf({ ...b, open: false }, 'x')).toBe(0);
});

test('auto-assign spreads people evenly', () => {
  const a = autoAssign(['a', 'b', 'c', 'd', 'e'], 2, () => 0.3);
  const sizes = [1, 2].map((g) => Object.values(a).filter((x) => x === g).length);
  expect(sizes.sort()).toEqual([2, 3]);
});

test('host moves people and closes everything', () => {
  breakoutHost.draft(['A', 'B'], {});
  breakoutHost.move('x', 2);
  breakoutHost.open();
  expect(groupOf(breakoutChannel.get(), 'x')).toBe(2);
  breakoutHost.move('x', 0);
  expect(breakoutChannel.get().assign).toEqual({});
  breakoutHost.close();
  expect(breakoutChannel.get()).toEqual(CLOSED);
});

test('later changes carry the time left, not the original countdown', () => {
  vi.useFakeTimers();
  breakoutHost.draft(['A', 'B'], {});
  breakoutHost.open();
  breakoutHost.closeIn(60);
  expect(breakoutChannel.get().closesIn).toBe(60);
  vi.advanceTimersByTime(20_000);
  breakoutHost.move('x', 1);
  expect(breakoutChannel.get().closesIn).toBe(40);
  breakoutHost.close();
  vi.useRealTimers();
});
