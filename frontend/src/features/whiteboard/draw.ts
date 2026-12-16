import type { Stroke } from '@/features/collab/protocol';

export const BOARD_RATIO = 16 / 9;

/** A stroke untouched for this long is finished, as far as drawing goes. */
const SETTLE_MS = 1_000;

/**
 * Draws the board, one call per frame. Finished strokes are kept as a picture
 * (`layer`, same size as the canvas), so a frame costs only the lines being
 * drawn now, however full the board is. Strokes are immutable: a changed one
 * is a new object, which is how changes are found.
 */
export function createBoardPainter(
  ctx: CanvasRenderingContext2D,
  layer: CanvasRenderingContext2D,
  w: number,
  h: number,
  now: () => number = () => performance.now(),
) {
  for (const c of [ctx, layer]) c.lineCap = c.lineJoin = 'round';
  let last: Stroke[] = [];
  let kept = 0; // strokes already in the layer: always last[0..kept)
  let recent: { index: number; at: number }[] = [];

  return (strokes: Stroke[]) => {
    const t = now();
    let same = 0;
    while (same < last.length && last[same] === strokes[same]) same++;
    if (same < kept) {
      layer.clearRect(0, 0, w, h); // undo, clear, or an old stroke grew
      kept = 0;
    }
    recent = recent.filter((r) => t - r.at < SETTLE_MS && r.index !== same);
    if (same < strokes.length) recent.push({ index: same, at: t });
    const settled = Math.min(strokes.length, ...recent.map((r) => r.index));
    for (; kept < settled; kept++) drawStroke(layer, strokes[kept]!, w, h);

    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0); // copy device pixels one to one
    if (kept > 0) ctx.drawImage(layer.canvas, 0, 0);
    ctx.restore();
    for (let i = kept; i < strokes.length; i++) drawStroke(ctx, strokes[i]!, w, h);
    last = strokes;
  };
}

/** Points are normalised, widths in board thousandths. */
function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke, w: number, h: number) {
  const [x0 = 0, y0 = 0] = s.points;
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = (s.width / 1000) * w;
  if (s.points.length === 2) {
    ctx.beginPath();
    ctx.arc(x0 * w, y0 * h, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x0 * w, y0 * h);
  for (let i = 2; i < s.points.length; i += 2) {
    ctx.lineTo((s.points[i] ?? 0) * w, (s.points[i + 1] ?? 0) * h);
  }
  ctx.stroke();
}

/** Largest 16:9 box that fits inside the container. */
export function fitBoard(cw: number, ch: number): { w: number; h: number } {
  const w = Math.min(cw, ch * BOARD_RATIO);
  return { w: Math.floor(w), h: Math.floor(w / BOARD_RATIO) };
}

/** Pointer position normalised to 0..1, rounded to keep messages small. */
export function normalise(clientX: number, clientY: number, rect: DOMRect): [number, number] {
  const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;
  return [clamp((clientX - rect.left) / rect.width), clamp((clientY - rect.top) / rect.height)];
}
