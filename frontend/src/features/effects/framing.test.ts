import { FULL, cropTransform, ease, targetCrop } from './framing';

const face = (cx: number, cy: number, size: number) => [
  { x: cx - size / 2, y: cy - size / 2 },
  { x: cx + size / 2, y: cy + size / 2 },
];

test('no face keeps the full frame', () => {
  expect(targetCrop([])).toEqual(FULL);
});

test('frames the largest face, head and shoulders, inside the frame', () => {
  const c = targetCrop([face(0.2, 0.2, 0.05), face(0.5, 0.5, 0.2)]);
  expect(c.z).toBeCloseTo(0.68);
  expect(c.x + c.z / 2).toBeCloseTo(0.5);
  expect(c.y).toBeGreaterThanOrEqual(0);
  expect(c.y + c.z).toBeLessThanOrEqual(1);
});

test('a face at the edge is clamped, and zoom is limited', () => {
  const c = targetCrop([face(0.98, 0.02, 0.01)]);
  expect(c.z).toBe(0.4);
  expect(c.x).toBeCloseTo(0.6);
  expect(c.y).toBe(0);
});

test('easing moves gradually and ignores jitter', () => {
  const target = { x: 0.3, y: 0.2, z: 0.5 };
  const next = ease(FULL, target);
  expect(next.z).toBeLessThan(1);
  expect(next.z).toBeGreaterThan(0.5);
  const near = { x: 0.301, y: 0.2, z: 0.5 };
  expect(ease(target, near)).toBe(target);
});

test('the transform maps the crop to the canvas', () => {
  const [k, , , , dx, dy] = cropTransform({ x: 0.25, y: 0.1, z: 0.5 }, 1000, 500);
  expect(k).toBe(2);
  expect(dx).toBe(-500);
  expect(dy).toBe(-100);
});
