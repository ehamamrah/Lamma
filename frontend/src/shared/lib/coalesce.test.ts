import { coalesce } from './coalesce';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test('the first call runs at once and a burst becomes one more', () => {
  const fn = vi.fn();
  const c = coalesce(fn, 200);
  for (let i = 0; i < 100; i++) c.call();
  expect(fn).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(200);
  expect(fn).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(1_000);
  expect(fn).toHaveBeenCalledTimes(2);
  c.call();
  expect(fn).toHaveBeenCalledTimes(3);
});

test('cancel drops the pending run and leaves no timer', () => {
  const fn = vi.fn();
  const c = coalesce(fn, 200);
  c.call();
  c.call();
  c.cancel();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(1_000);
  expect(fn).toHaveBeenCalledTimes(1);
});
