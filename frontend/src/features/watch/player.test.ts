import { parseMessage } from './player';

test('reads time and state from embed messages', () => {
  expect(
    parseMessage(
      JSON.stringify({ event: 'infoDelivery', info: { currentTime: 4.2, playerState: 1 } }),
    ),
  ).toEqual({ time: 4.2, state: 1 });
  expect(parseMessage({ event: 'onStateChange', info: 2 })).toEqual({ state: 2 });
  expect(parseMessage('{bad')).toBeNull();
  expect(parseMessage({ event: 'infoDelivery', info: { currentTime: 'x' } })).toEqual({
    time: undefined,
    state: undefined,
  });
});
