import { nextFocus, spotlightChannel, spotlightHost } from './spotlight';

test('speaker view holds the current speaker briefly', () => {
  let f = nextFocus({ id: null, since: 0 }, 'a', 0);
  expect(f).toEqual({ id: 'a', since: 0 });
  f = nextFocus(f, 'b', 500);
  expect(f.id).toBe('a');
  f = nextFocus(f, 'b', 1_300);
  expect(f.id).toBe('b');
  expect(nextFocus(f, null, 5_000).id).toBe('b'); // silence keeps the last speaker
});

test('the host toggles the spotlight', () => {
  spotlightHost.toggle('a');
  expect(spotlightChannel.get().id).toBe('a');
  spotlightHost.toggle('b');
  expect(spotlightChannel.get().id).toBe('b');
  spotlightHost.toggle('b');
  expect(spotlightChannel.get().id).toBeNull();
});
