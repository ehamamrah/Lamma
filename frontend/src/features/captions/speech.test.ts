import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Recognizer, installLocal } from './speech';

class FakeRecognition {
  static last: FakeRecognition;
  static available = vi.fn<() => Promise<string>>();
  static install = vi.fn<() => Promise<boolean>>();
  onerror: ((e: { error: string }) => void) | null = null;
  onresult: ((e: unknown) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognition.last = this;
  }
}

const never = () => new Promise<boolean>(() => undefined);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('installLocal', () => {
  it('gives up on a download that never starts', async () => {
    FakeRecognition.install.mockImplementation(never);
    FakeRecognition.available.mockResolvedValue('downloadable');
    const done = installLocal('en-US');
    await vi.advanceTimersByTimeAsync(121_000);
    await expect(done).resolves.toBe(false);
  });

  it('waits for a slow download, even if install never settles', async () => {
    FakeRecognition.install.mockImplementation(never);
    FakeRecognition.available.mockResolvedValue('downloading');
    const settled = vi.fn();
    void installLocal('en-US').then(settled);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(settled).not.toHaveBeenCalled();
    FakeRecognition.available.mockResolvedValue('available');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(settled).toHaveBeenCalledWith(true);
  });

  it('reports a refused install', async () => {
    FakeRecognition.install.mockRejectedValue(new Error('no'));
    const done = installLocal('en-US');
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(done).resolves.toBe(false);
  });
});

describe('Recognizer', () => {
  const fail = (n: number) => {
    for (let i = 0; i < n; i++) FakeRecognition.last.onerror?.({ error: 'network' });
  };

  it('stops when the speech service stays unreachable', () => {
    const fatal = vi.fn();
    new Recognizer('en-US', false, vi.fn(), fatal).start();
    fail(4);
    expect(fatal).not.toHaveBeenCalled();
    fail(1);
    expect(fatal).toHaveBeenCalledWith('network');
  });

  it('forgives network errors once speech is heard again', () => {
    const fatal = vi.fn();
    new Recognizer('en-US', false, vi.fn(), fatal).start();
    fail(4);
    FakeRecognition.last.onresult?.({ resultIndex: 0, results: [] });
    fail(4);
    expect(fatal).not.toHaveBeenCalled();
  });
});
