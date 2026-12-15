import { baseLang, latest, parseCaption, useCaptionLines } from './captions';

const line = (identity: string, id: number, final: boolean, at: number) => ({
  identity,
  name: identity,
  id,
  text: `t${id}`,
  final,
  lang: 'en-US',
  at,
});

test('captions are validated', () => {
  const ok = { id: 3, text: 'hello', final: true, lang: 'en-US' };
  expect(parseCaption(ok)).toEqual(ok);
  expect(parseCaption({ ...ok, text: 'x'.repeat(401) })).toBeNull();
  expect(parseCaption({ ...ok, text: '' })).toBeNull();
  expect(parseCaption({ ...ok, lang: 'en"><' })).toBeNull();
  expect(parseCaption({ ...ok, id: -1 })).toBeNull();
});

test('a late interim never replaces its final text', () => {
  const s = useCaptionLines.getState();
  s.clear();
  s.put(line('a', 1, true, 1));
  s.put(line('a', 1, false, 2));
  expect(useCaptionLines.getState().lines.a?.final).toBe(true);
  s.put(line('a', 2, false, 3));
  expect(useCaptionLines.getState().lines.a?.id).toBe(2);
});

test('old lines fade, newest are shown', () => {
  const s = useCaptionLines.getState();
  s.clear();
  s.put(line('a', 1, true, 1_000));
  s.put(line('b', 1, true, 5_000));
  s.prune(9_000);
  expect(Object.keys(useCaptionLines.getState().lines)).toEqual(['b']);
  expect(latest({ x: line('x', 1, true, 2), y: line('y', 1, true, 1) }, 1)[0]?.identity).toBe('x');
});

test('base languages', () => {
  expect(baseLang('en-US')).toBe('en');
  expect(baseLang('ar')).toBe('ar');
});
