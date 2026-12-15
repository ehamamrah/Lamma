import { renderHook } from '@testing-library/react';
import { handsChannel, handsHost } from '@/features/hands/hands';
import { BROADCAST_MS, useHostChannels } from './hostChannel';

const publishData = vi.fn(() => Promise.resolve());
const room = { localParticipant: { publishData }, remoteParticipants: new Map() };
vi.mock('@livekit/components-react', () => ({ useRoomContext: () => room }));

beforeEach(() => {
  vi.useFakeTimers();
  publishData.mockClear();
});
afterEach(() => vi.useRealTimers());

const lastState = () => {
  const [bytes] = publishData.mock.lastCall as unknown as [Uint8Array];
  return JSON.parse(new TextDecoder().decode(bytes)) as { s: { queue: string[] } };
};

test('a burst of raised hands becomes two broadcasts, the last one complete', () => {
  const { unmount } = renderHook(() => useHostChannels(true));
  for (let i = 0; i < 100; i++) handsHost.raise(`p${i}`);
  vi.advanceTimersByTime(BROADCAST_MS);
  expect(publishData).toHaveBeenCalledTimes(2);
  expect(lastState().s.queue).toHaveLength(100);
  handsHost.next();
  unmount();
  vi.advanceTimersByTime(BROADCAST_MS * 5);
  expect(vi.getTimerCount()).toBe(0);
  expect(handsChannel.get().queue).toEqual([]);
});
