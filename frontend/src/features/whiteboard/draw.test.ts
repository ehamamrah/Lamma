import type { Stroke } from '@/features/collab/protocol';
import { createBoardPainter, fitBoard, normalise } from './draw';

test('fitBoard keeps 16:9 inside the container', () => {
  expect(fitBoard(1600, 2000)).toEqual({ w: 1600, h: 900 });
  expect(fitBoard(2000, 900)).toEqual({ w: 1600, h: 900 });
});

test('normalise clamps and rounds', () => {
  const rect = { left: 10, top: 10, width: 100, height: 50 } as DOMRect;
  expect(normalise(60, 35, rect)).toEqual([0.5, 0.5]);
  expect(normalise(-50, 500, rect)).toEqual([0, 1]);
  expect(normalise(43.33333, 10, rect)).toEqual([0.3333, 0]);
});

/** A context that records what it shows as a list of "colour:points". */
function fakeCtx() {
  const canvas = { shown: [] as string[] };
  const ctx = {
    canvas,
    strokeStyle: '',
    lines: 0,
    n: 1,
    clearRect: () => (canvas.shown = []),
    drawImage: (src: { shown: string[] }) => canvas.shown.push(...src.shown),
    beginPath: () => (ctx.n = 1),
    moveTo: () => undefined,
    lineTo: () => (ctx.n++, ctx.lines++),
    stroke: () => canvas.shown.push(`${ctx.strokeStyle}:${ctx.n}`),
    save: () => undefined,
    restore: () => undefined,
    setTransform: () => undefined,
  };
  return ctx;
}

const stroke = (id: string, n: number): Stroke => ({
  id,
  by: 'a',
  color: id,
  width: 5,
  points: Array.from({ length: n * 2 }, () => 0.5),
});

test('the painter redraws only live strokes, and always shows the whole board', () => {
  const [ctx, layer] = [fakeCtx(), fakeCtx()];
  let t = 0;
  const as2d = (c: unknown) => c as CanvasRenderingContext2D;
  const paint = createBoardPainter(as2d(ctx), as2d(layer), 100, 100, () => t);
  const show = (strokes: Stroke[]) => {
    t += 16;
    paint(strokes);
    expect(ctx.canvas.shown).toEqual(strokes.map((s) => `${s.id}:${s.points.length / 2}`));
  };

  let board = Array.from({ length: 500 }, (_, i) => stroke(`s${i}`, 100));
  show(board);
  t += 2_000;
  // One more line, growing for 60 frames on a full board.
  ctx.lines = layer.lines = 0;
  for (let n = 2; n < 62; n++) show([...board, stroke('new', n)]);
  // Redrawing everything would be 60 × 49,500 lines.
  expect(ctx.lines + layer.lines).toBeLessThan(55_000);

  // Two people drawing at once, an undo in the middle, a clear.
  board = [...board, stroke('new', 61)];
  for (let n = 2; n < 20; n++) {
    show([...board, stroke('a', n), stroke('b', 5)]);
    show([...board, stroke('a', n), stroke('b', 5 + n)]);
  }
  t += 2_000;
  show(board.filter((s) => s.id !== 's3'));
  show([]);
  show([stroke('z', 3)]);
});
