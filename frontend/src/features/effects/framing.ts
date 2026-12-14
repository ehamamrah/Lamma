import type { Landmark } from './visionTypes';

/** A square-in-proportion crop of the frame, in 0..1 units (z = zoom size). */
export interface Crop {
  x: number;
  y: number;
  z: number;
}

export const FULL: Crop = { x: 0, y: 0, z: 1 };

const HEAD_ROOM = 0.38; // face centre sits this far down the crop
const FACE_SHARE = 3.4; // crop height ≈ this many face heights (head and shoulders)
const MIN_Z = 0.4; // never zoom in more than 2.5×
const EASE = 0.06; // per frame: slow, steady camera moves
const DEAD_ZONE = 0.02; // ignore tiny head movements

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The crop that frames the largest face, or the full frame when none. */
export function targetCrop(faces: readonly (readonly Landmark[])[]): Crop {
  let best: { cx: number; cy: number; size: number } | null = null;
  for (const lm of faces) {
    if (lm.length === 0) continue;
    let [x0, y0, x1, y1] = [1, 1, 0, 0];
    for (const p of lm) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
    const size = y1 - y0;
    if (size > 0 && (!best || size > best.size)) {
      best = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size };
    }
  }
  if (!best) return FULL;
  const z = clamp(best.size * FACE_SHARE, MIN_Z, 1);
  return {
    x: clamp(best.cx - z / 2, 0, 1 - z),
    y: clamp(best.cy - z * HEAD_ROOM, 0, 1 - z),
    z,
  };
}

/** Moves `cur` a little towards `target`, ignoring jitter. */
export function ease(cur: Crop, target: Crop): Crop {
  const far =
    Math.abs(target.x - cur.x) > DEAD_ZONE ||
    Math.abs(target.y - cur.y) > DEAD_ZONE ||
    Math.abs(target.z - cur.z) > DEAD_ZONE;
  if (!far) return cur;
  const step = (a: number, b: number) => a + (b - a) * EASE;
  const z = step(cur.z, target.z);
  return {
    x: clamp(step(cur.x, target.x), 0, 1 - z),
    y: clamp(step(cur.y, target.y), 0, 1 - z),
    z,
  };
}

/** The canvas transform that shows `c` of a w×h frame across the whole canvas. */
export function cropTransform(
  c: Crop,
  w: number,
  h: number,
): [number, number, number, number, number, number] {
  const k = 1 / c.z;
  return [k, 0, 0, k, -c.x * w * k, -c.y * h * k];
}
