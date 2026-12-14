import { expectedPos, parseWatch, youTubeId } from './watch';

test('finds YouTube ids in common link shapes', () => {
  const id = 'dQw4w9WgXcQ';
  expect(youTubeId(`https://www.youtube.com/watch?v=${id}&t=42`)).toBe(id);
  expect(youTubeId(`https://youtu.be/${id}?si=abc`)).toBe(id);
  expect(youTubeId(`https://m.youtube.com/shorts/${id}`)).toBe(id);
  expect(youTubeId(`https://www.youtube.com/live/${id}`)).toBe(id);
  expect(youTubeId(`https://www.youtube.com/embed/${id}`)).toBe(id);
});

test('rejects anything else', () => {
  expect(youTubeId('https://evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
  expect(youTubeId('https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBeNull();
  expect(youTubeId('javascript:alert(1)')).toBeNull();
  expect(youTubeId('https://www.youtube.com/watch?v=short')).toBeNull();
  expect(youTubeId('not a url')).toBeNull();
});

test('watch state is validated', () => {
  const ok = { video: 'dQw4w9WgXcQ', playing: true, pos: 12.5 };
  expect(parseWatch(ok)).toEqual(ok);
  expect(parseWatch({ ...ok, video: '"><script>' })).toBeNull();
  expect(parseWatch({ ...ok, pos: -1 })).toBeNull();
  expect(parseWatch({ ...ok, pos: Infinity })).toBeNull();
});

test('position advances only while playing', () => {
  expect(expectedPos({ video: 'x', playing: true, pos: 10 }, 2_500)).toBe(12.5);
  expect(expectedPos({ video: 'x', playing: false, pos: 10 }, 2_500)).toBe(10);
});
