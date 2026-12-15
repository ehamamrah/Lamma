import { create } from 'zustand';
import type { Sound } from './reactions';

const PREF_KEY = 'lamma.sounds';

/** Whether soundboard clips play on this device (remembered). */
export const useSoundPref = create<{ on: boolean; toggle: () => void }>()((set, get) => ({
  on: readPref(),
  toggle: () => {
    const on = !get().on;
    try {
      localStorage.setItem(PREF_KEY, on ? '1' : '0');
    } catch {
      // storage blocked: keep the choice for this visit only
    }
    set({ on });
  },
}));

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== '0';
  } catch {
    return true;
  }
}

const CLIP_MS = 4_000; // longer than any clip
let ctx: AudioContext | null = null;
let sleep: ReturnType<typeof setTimeout> | undefined;
let noiseBuffer: AudioBuffer | null = null;

/** Plays a clip with WebAudio. Best effort: silent if audio is unavailable. */
export function playSound(sound: Sound) {
  if (!useSoundPref.getState().on || typeof AudioContext === 'undefined') return;
  ctx ??= new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  const out = ctx.createGain();
  out.gain.value = 0.25;
  out.connect(ctx.destination);
  CLIPS[sound](ctx, out, ctx.currentTime);
  setTimeout(() => out.disconnect(), CLIP_MS);
  // An idle context keeps the audio hardware awake; sleep until the next clip.
  clearTimeout(sleep);
  sleep = setTimeout(() => void ctx?.suspend().catch(() => undefined), CLIP_MS + 500);
}

type Clip = (c: AudioContext, out: AudioNode, t: number) => void;

/** Two shared seconds of noise: an applause plays 90 slices of it. */
function noise(c: AudioContext): AudioBuffer {
  if (noiseBuffer) return noiseBuffer;
  const buf = c.createBuffer(1, 2 * c.sampleRate, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  noiseBuffer = buf;
  return buf;
}

/** A short burst of filtered noise. */
function hit(c: AudioContext, out: AudioNode, t: number, freq: number, dur: number, vol = 1) {
  const src = c.createBufferSource();
  src.buffer = noise(c);
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  const env = c.createGain();
  env.gain.setValueAtTime(vol, t);
  env.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(filter).connect(env).connect(out);
  // A random slice, so repeated hits don't sound identical (dur is under 1.2 s).
  src.start(t, Math.random() * 0.8);
  src.stop(t + dur);
}

/** A tone with an attack/release envelope. */
function tone(
  c: AudioContext,
  out: AudioNode,
  t: number,
  { freq, dur, type = 'sine', vol = 0.6, to }: ToneOpts,
) {
  const osc = c.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
  const env = c.createGain();
  env.gain.setValueAtTime(0.0001, t);
  env.gain.exponentialRampToValueAtTime(vol, t + 0.02);
  env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(env).connect(out);
  osc.start(t);
  osc.stop(t + dur);
}

interface ToneOpts {
  freq: number;
  dur: number;
  type?: OscillatorType;
  vol?: number;
  to?: number;
}

const CLIPS: Record<Sound, Clip> = {
  applause: (c, out, t) => {
    for (let i = 0; i < 90; i++) {
      hit(c, out, t + Math.random() * 2, 1_500 + Math.random() * 2_000, 0.06, 0.5);
    }
  },
  drumroll: (c, out, t) => {
    for (let i = 0; i < 30; i++) hit(c, out, t + i * 0.05, 300, 0.08, 0.3 + i / 40);
    hit(c, out, t + 1.55, 6_000, 1.2, 1);
    tone(c, out, t + 1.55, { freq: 120, dur: 0.4, to: 50, vol: 0.8 });
  },
  tada: (c, out, t) => {
    for (const f of [523, 659, 784]) {
      tone(c, out, t, { freq: f, dur: 0.15, type: 'sawtooth', vol: 0.15 });
      tone(c, out, t + 0.18, { freq: f, dur: 1, type: 'sawtooth', vol: 0.15 });
    }
  },
  airhorn: (c, out, t) => {
    for (const [start, dur] of [
      [0, 0.25],
      [0.3, 0.25],
      [0.6, 0.9],
    ] as const) {
      for (const f of [466, 470, 233]) {
        tone(c, out, t + start, { freq: f, dur, type: 'sawtooth', vol: 0.12 });
      }
    }
  },
  rimshot: (c, out, t) => {
    tone(c, out, t, { freq: 180, dur: 0.15, to: 90 });
    tone(c, out, t + 0.2, { freq: 140, dur: 0.18, to: 70 });
    hit(c, out, t + 0.45, 8_000, 0.6, 0.9);
  },
  crickets: (c, out, t) => {
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) {
        tone(c, out, t + i * 0.55 + j * 0.06, { freq: 4_400, dur: 0.04, vol: 0.2 });
      }
    }
  },
};
