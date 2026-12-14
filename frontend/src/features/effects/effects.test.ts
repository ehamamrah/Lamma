import { isActive, loadSettings } from './effects';

describe('loadSettings', () => {
  it('restores saved choices', () => {
    expect(loadSettings('{"background":"ocean","mask":"cat"}')).toEqual({
      background: 'ocean',
      mask: 'cat',
      framing: false,
    });
    expect(loadSettings('{"framing":true}').framing).toBe(true);
  });

  it('ignores unknown, missing or broken values', () => {
    const none = { background: 'none', mask: 'none', framing: false };
    expect(loadSettings(null)).toEqual(none);
    expect(loadSettings('not json')).toEqual(none);
    expect(loadSettings('{"background":"evil","mask":42}')).toEqual(none);
  });

  it('never restores a custom image background (the image is not saved)', () => {
    expect(loadSettings('{"background":"custom"}').background).toBe('none');
  });
});

it('isActive', () => {
  const off = { background: 'none', mask: 'none', framing: false } as const;
  expect(isActive(off)).toBe(false);
  expect(isActive({ ...off, background: 'blur' })).toBe(true);
  expect(isActive({ ...off, mask: 'crown' })).toBe(true);
  expect(isActive({ ...off, framing: true })).toBe(true);
});
