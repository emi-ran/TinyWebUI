/**
 * The Peyk mark in motion, drawn on a canvas: an open ring, the satellite riding
 * in its gap, and the body it circles. The sign-in page and the voice call share
 * it; web/public/favicon.svg is the same shape standing still.
 */
export type Orbit = {
  x: number;
  y: number;
  radius: number;
  /** Where the satellite is, in radians. */
  angle: number;
  /** The opening around the satellite, in radians. */
  gap: number;
  /** How much of the ring outside the gap is drawn, 0 to 1. */
  drawn?: number;
  line: number;
  satellite: number;
  /** Radius of the centre dot; 0 for none. */
  core: number;
  /** How far a voice or a keystroke pushes the ring out of round, in pixels. */
  wave?: number;
  /** How many ripples go round the ring, and where they are in their travel. */
  ripples?: number;
  phase?: number;
};

const STEPS = 160;

export function drawOrbit(ctx: CanvasRenderingContext2D, orbit: Orbit, color: string): void {
  const { x, y, radius, angle, gap, drawn = 1, line, satellite, core, wave = 0, ripples = 7, phase = 0 } = orbit;
  const end = angle - gap / 2;
  const length = (Math.PI * 2 - gap) * drawn;
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = line;
  ctx.beginPath();
  for (let i = 0; i <= STEPS; i++) {
    const turn = end - length + (length * i) / STEPS;
    // Pinned at both ends, so the ripple never reaches into the gap.
    const reach = radius + wave * Math.sin(turn * ripples + phase) * Math.sin((Math.PI * i) / STEPS);
    const px = x + Math.cos(turn) * reach;
    const py = y + Math.sin(turn) * reach;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.stroke();
  dot(ctx, x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, satellite);
  if (core > 0) dot(ctx, x, y, core);
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number): void {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}
