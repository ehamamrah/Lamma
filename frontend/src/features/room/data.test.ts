import type { RoomEvent, Room, TextStreamReader } from 'livekit-client';
import { onServerData, readText } from './data';

function fakeRoom() {
  let listener: ((...args: unknown[]) => void) | undefined;
  const room = {
    on: (_e: RoomEvent, l: (...args: unknown[]) => void) => (listener = l),
    off: () => undefined,
  } as unknown as Room;
  return { room, emit: (...args: unknown[]) => listener?.(...args) };
}

test('only server packets (no sender, no identity) reach the handler', () => {
  const { room, emit } = fakeRoom();
  const handler = vi.fn();
  onServerData(room, 'lamma.chat', handler);
  const payload = new Uint8Array([1]);
  emit(payload, undefined, 0, 'lamma.chat', 0, 'guest-not-yet-known'); // spoof window
  emit(payload, { identity: 'g' }, 0, 'lamma.chat', 0, 'g');
  emit(payload, undefined, 0, 'lamma.other', 0, '');
  expect(handler).not.toHaveBeenCalled();
  emit(payload, undefined, 0, 'lamma.chat', 0, '');
  expect(handler).toHaveBeenCalledTimes(1);
});

test('a text stream is read up to the limit, then cancelled', async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = (parts: number) =>
    (async function* () {
      try {
        for (; pulled < parts; pulled++) yield 'x'.repeat(10);
      } finally {
        cancelled = pulled < parts;
      }
    })() as unknown as TextStreamReader;
  expect(await readText(stream(3), 30)).toBe('x'.repeat(30));
  expect(cancelled).toBe(false);
  pulled = 0;
  expect(await readText(stream(1_000_000), 30)).toBeNull();
  expect(cancelled).toBe(true);
  expect(pulled).toBe(3);
});
