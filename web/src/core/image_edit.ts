/**
 * The picture editor's geometry and drawing. Everything is in the picture's own
 * pixels, so what is seen scaled on screen is what is saved.
 */
export type Point = { x: number, y: number };
export type Rect = { x: number, y: number, w: number, h: number };
export const SHAPES = ['line', 'arrow', 'rect', 'ellipse', 'triangle', 'diamond', 'star', 'heart'] as const;
export type Shape = typeof SHAPES[number];
export type Mark =
  | { kind: 'pen', points: Point[], color: string, width: number }
  | { kind: 'shape', shape: Shape, a: Point, b: Point, color: string, width: number }
  | { kind: 'text', at: Point, text: string, color: string, size: number };

/** A shape as the polylines that draw it, inside the box dragged from `a` to `b`. */
export function outline(shape: Shape, a: Point, b: Point): Point[][] {
  if (shape === 'line') return [[a, b]];
  if (shape === 'arrow') {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const head = Math.hypot(b.x - a.x, b.y - a.y) * .22;
    const wing = (turn: number) => ({ x: b.x - head * Math.cos(angle + turn), y: b.y - head * Math.sin(angle + turn) });
    return [[a, b], [wing(.5), b, wing(-.5)]];
  }
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  const at = (u: number, v: number) => ({ x: x + u * w, y: y + v * h });
  const round = (n: number, point: (t: number) => Point) => Array.from({ length: n + 1 }, (_, i) => point((i % n) / n * Math.PI * 2));
  if (shape === 'rect') return [[at(0, 0), at(1, 0), at(1, 1), at(0, 1), at(0, 0)]];
  if (shape === 'triangle') return [[at(.5, 0), at(1, 1), at(0, 1), at(.5, 0)]];
  if (shape === 'diamond') return [[at(.5, 0), at(1, .5), at(.5, 1), at(0, .5), at(.5, 0)]];
  if (shape === 'ellipse') return [round(64, (t) => at(.5 + .5 * Math.cos(t), .5 + .5 * Math.sin(t)))];
  if (shape === 'star') {
    const points = Array.from({ length: 10 }, (_, i) => {
      const t = i / 10 * Math.PI * 2 - Math.PI / 2, r = i % 2 ? .22 : .53;
      return at(.5 + r * Math.cos(t), .53 + r * Math.sin(t));
    });
    return [[...points, points[0]]];
  }
  return [round(64, (t) => at(
    .5 + .5 * Math.sin(t) ** 3,
    .5 - (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t) + 2.5) / 29
  ))];
}

const lines = (mark: Exclude<Mark, { kind: 'text' }>) => (mark.kind === 'pen' ? [mark.points] : outline(mark.shape, mark.a, mark.b));
/** The room a text mark takes, near enough to be picked up by. */
const textBox = (mark: Extract<Mark, { kind: 'text' }>): Rect => ({ x: mark.at.x, y: mark.at.y - mark.size / 2, w: mark.text.length * mark.size * .58, h: mark.size });

function toSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len)) : 0;
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The topmost mark within `reach` of the point, or -1. */
export function markAt(marks: Mark[], p: Point, reach: number): number {
  for (let i = marks.length - 1; i >= 0; i--) {
    const mark = marks[i];
    if (mark.kind === 'text') {
      const box = textBox(mark);
      if (p.x >= box.x - reach && p.x <= box.x + box.w + reach && p.y >= box.y - reach && p.y <= box.y + box.h + reach) return i;
    } else if (lines(mark).some((line) => line.some((point, j) => toSegment(p, point, line[j + 1] ?? point) <= reach + mark.width / 2))) return i;
  }
  return -1;
}

export function moved(mark: Mark, dx: number, dy: number): Mark {
  const shift = (p: Point) => ({ x: p.x + dx, y: p.y + dy });
  if (mark.kind === 'pen') return { ...mark, points: mark.points.map(shift) };
  if (mark.kind === 'shape') return { ...mark, a: shift(mark.a), b: shift(mark.b) };
  return { ...mark, at: shift(mark.at) };
}

export function drawMarks(ctx: CanvasRenderingContext2D, marks: Mark[]): void {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const mark of marks) {
    if (mark.kind === 'text') {
      ctx.font = `600 ${mark.size}px system-ui, sans-serif`;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = mark.color;
      ctx.fillText(mark.text, mark.at.x, mark.at.y);
      continue;
    }
    ctx.strokeStyle = mark.color;
    ctx.lineWidth = mark.width;
    for (const line of lines(mark)) {
      ctx.beginPath();
      line.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      // A single tap is a dot.
      if (line.length === 1) ctx.lineTo(line[0].x, line[0].y);
      ctx.stroke();
    }
  }
}

/** A numbered pin, where a comment points. */
export function drawPins(ctx: CanvasRenderingContext2D, pins: Point[], radius: number): void {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${radius * 1.2}px system-ui, sans-serif`;
  pins.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#dc2626';
    ctx.fill();
    ctx.lineWidth = radius * .18;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillText(String(i + 1), p.x, p.y);
  });
}

/** The largest rectangle of the given width/height ratio, centred; the whole picture when free. */
export function startCrop(width: number, height: number, ratio: number | null): Rect {
  if (!ratio) return { x: 0, y: 0, w: width, h: height };
  const w = Math.min(width, height * ratio);
  return { x: (width - w) / 2, y: (height - w / ratio) / 2, w, h: w / ratio };
}

export type Handle = 'move' | 'nw' | 'ne' | 'sw' | 'se';

/** The crop after dragging `handle` by (dx, dy) from `from`, kept inside the picture. */
export function dragCrop(from: Rect, handle: Handle, dx: number, dy: number, width: number, height: number, ratio: number | null): Rect {
  const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
  if (handle === 'move') return { ...from, x: clamp(from.x + dx, 0, width - from.w), y: clamp(from.y + dy, 0, height - from.h) };
  const left = handle[1] === 'w', top = handle[0] === 'n';
  // The opposite corner stays where it is.
  const ax = left ? from.x + from.w : from.x, ay = top ? from.y + from.h : from.y;
  const roomW = left ? ax : width - ax, roomH = top ? ay : height - ay;
  const min = Math.min(width, height) * .05;
  let w = clamp(from.w + (left ? -dx : dx), min, roomW);
  let h = clamp(from.h + (top ? -dy : dy), min, roomH);
  if (ratio) {
    w = Math.min(Math.max(w, h * ratio), roomW, roomH * ratio);
    h = w / ratio;
  }
  return { x: left ? ax - w : ax, y: top ? ay - h : ay, w, h };
}
