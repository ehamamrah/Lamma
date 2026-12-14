import { createComboTracker, parseReaction, parseSound } from './reactions';

test('accepts only known emojis', () => {
  expect(parseReaction({ e: '🎉' })).toBe('🎉');
  expect(parseReaction({ e: '<img src=x>' })).toBeNull();
  expect(parseReaction('🎉')).toBeNull();
  expect(parseReaction(null)).toBeNull();
});

test('accepts only known sounds', () => {
  expect(parseSound({ s: 'tada' })).toBe('tada');
  expect(parseSound({ s: 'toString' })).toBeNull();
  expect(parseSound({ e: '🎉' })).toBeNull();
});

test('a combo needs several different people in a short window', () => {
  let t = 0;
  const combo = createComboTracker({ min: 3, windowMs: 2_000, cooldownMs: 5_000, now: () => t });
  expect(combo('🎉', 'a')).toBe(0);
  expect(combo('🎉', 'a')).toBe(0); // same person twice
  expect(combo('👍', 'b')).toBe(0); // other emoji
  expect(combo('🎉', 'b')).toBe(0);
  t = 1_000;
  expect(combo('🎉', 'c')).toBe(3);
  expect(combo('🎉', 'd')).toBe(0); // cooling down
  t = 10_000;
  expect(combo('🎉', 'e')).toBe(0); // old hits expired
});
