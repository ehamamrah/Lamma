import type { RemoteParticipant } from 'livekit-client';
import { acceptHostState } from '@/features/room/hostChannel';
import { handsChannel, handsHost, lower, parseHandMsg, raise } from './hands';

const person = (identity: string, role: 'host' | 'guest') =>
  ({ identity, metadata: JSON.stringify({ role }) }) as unknown as RemoteParticipant;

beforeEach(() => handsChannel.reset());

test('the queue keeps order and each person once', () => {
  expect(raise(raise(raise([], 'a'), 'b'), 'a')).toEqual(['a', 'b']);
  expect(lower(['a', 'b'], 'a')).toEqual(['b']);
  const q = ['a'];
  expect(lower(q, 'x')).toBe(q);
});

test('host decisions: next lowers the first hand', () => {
  handsHost.raise('a');
  handsHost.raise('b');
  handsHost.next();
  expect(handsChannel.get().queue).toEqual(['b']);
  handsHost.clear();
  expect(handsChannel.get().queue).toEqual([]);
});

test('only the host can announce the queue, and it is validated', () => {
  acceptHostState('lamma.hands', person('g', 'guest'), { s: { queue: ['g'] } });
  expect(handsChannel.get().queue).toEqual([]);
  acceptHostState('lamma.hands', person('h', 'host'), { s: { queue: ['<b>'.repeat(30)] } });
  expect(handsChannel.get().queue).toEqual([]);
  acceptHostState('lamma.hands', person('h', 'host'), { s: { queue: ['a', 'a', 'b'] } });
  expect(handsChannel.get().queue).toEqual(['a', 'b']);
});

test('guest messages are only raise or lower', () => {
  expect(parseHandMsg({ t: 'raise' })).toEqual({ t: 'raise' });
  expect(parseHandMsg({ t: 'lower', who: 'x' })).toEqual({ t: 'lower' });
  expect(parseHandMsg({ t: 'next' })).toBeNull();
});
