export const REACTION_TOPIC = 'lamma.reaction';

export const EMOJIS = ['👍', '👏', '❤️', '😂', '🎉', '😮', '✋'] as const;
export type Emoji = (typeof EMOJIS)[number];

/** Soundboard clips, synthesised locally (sounds.ts): no audio is sent. */
export const SOUNDS = {
  applause: { emoji: '👏', label: 'Applause' },
  drumroll: { emoji: '🥁', label: 'Drum roll' },
  tada: { emoji: '🎺', label: 'Ta-da' },
  airhorn: { emoji: '📯', label: 'Air horn' },
  rimshot: { emoji: '😆', label: 'Ba-dum-tss' },
  crickets: { emoji: '🦗', label: 'Crickets' },
} as const;
export type Sound = keyof typeof SOUNDS;
const SOUND_NAMES = Object.keys(SOUNDS) as Sound[];

/** Accepts only emojis from the fixed set, so peers cannot inject text. */
export function parseReaction(v: unknown): Emoji | null {
  if (typeof v !== 'object' || v === null) return null;
  const e = (v as { e?: unknown }).e;
  return EMOJIS.find((x) => x === e) ?? null;
}

/** Accepts only known sound names. */
export function parseSound(v: unknown): Sound | null {
  if (typeof v !== 'object' || v === null) return null;
  const s = (v as { s?: unknown }).s;
  return SOUND_NAMES.find((x) => x === s) ?? null;
}

/**
 * Detects a combo: the same emoji from at least `min` different people within
 * `windowMs`. Returns how many joined in, or 0. A combo for an emoji fires at
 * most once per `cooldownMs`.
 */
export function createComboTracker({
  min = 3,
  windowMs = 2_500,
  cooldownMs = 4_000,
  now = Date.now,
} = {}) {
  const recent = new Map<string, { by: string; at: number }[]>();
  const lastFired = new Map<string, number>();
  return (emoji: string, by: string): number => {
    const t = now();
    const hits = (recent.get(emoji) ?? []).filter((h) => t - h.at < windowMs && h.by !== by);
    hits.push({ by, at: t });
    recent.set(emoji, hits);
    if (hits.length < min || t - (lastFired.get(emoji) ?? -Infinity) < cooldownMs) return 0;
    lastFired.set(emoji, t);
    return hits.length;
  };
}
