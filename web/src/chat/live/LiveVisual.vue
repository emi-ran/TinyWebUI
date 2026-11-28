<script setup lang="ts">
/**
 * The voice call's picture: a turning sphere of dots that the voice pushes out
 * of shape. Drawn on a canvas, since hundreds of moving points are too many
 * elements. Decorative: the status line under it says the same in words.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
  state: 'connecting' | 'listening' | 'speaking' | 'muted' | 'ending';
  levels: () => { input: number; output: number };
}>();

const canvas = ref<HTMLCanvasElement>();

const COUNT = 420;
// Evenly spread over the sphere (a Fibonacci lattice).
const DOTS = Array.from({ length: COUNT }, (_, i) => {
  const y = 1 - (i / (COUNT - 1)) * 2;
  const ring = Math.sqrt(1 - y * y);
  const turn = i * Math.PI * (3 - Math.sqrt(5));
  return { x: Math.cos(turn) * ring, y, z: Math.sin(turn) * ring };
});
const TILT = 0.35;
const SPEED = { connecting: 1.1, listening: 0.75, speaking: 1.2, muted: 0.12, ending: 0.75 } as const;

let frame = 0;
let last = 0;
let clock = 0;
let level = 0;
let speed: number = SPEED.connecting;
let still: MediaQueryList | undefined;
let resized: ResizeObserver | undefined;

function heard(): number {
  if (props.state === 'muted' || props.state === 'connecting') return 0;
  const { input, output } = props.levels();
  const raw = props.state === 'speaking' ? output : props.state === 'listening' ? input : Math.max(input, output);
  // Speech sits low on a linear scale; the root lifts it into view.
  return Number.isFinite(raw) ? Math.sqrt(Math.min(1, Math.max(0, raw))) : 0;
}

function draw() {
  const el = canvas.value;
  const ctx = el?.getContext('2d');
  if (!el || !ctx) return;
  const size = el.clientWidth;
  const pixels = Math.round(size * (window.devicePixelRatio || 1));
  if (!pixels) return;
  if (el.width !== pixels) el.width = el.height = pixels;
  ctx.setTransform(pixels / size, 0, 0, pixels / size, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = getComputedStyle(el).color;

  const half = size / 2;
  // Room for the furthest a dot is pushed (1 + 0.34).
  const breath = props.state === 'connecting' && !still?.matches ? 0.05 * Math.sin(clock * 4) : 0;
  const radius = half * (0.72 + breath);
  const cos = Math.cos(clock * 0.45);
  const sin = Math.sin(clock * 0.45);
  const tiltCos = Math.cos(TILT);
  const tiltSin = Math.sin(TILT);
  for (const dot of DOTS) {
    const push = 1 + level * 0.34 * Math.sin(dot.y * 6 + clock * 5) * Math.cos(dot.x * 4 - clock * 3);
    const x = (dot.x * cos + dot.z * sin) * push;
    const z = (dot.z * cos - dot.x * sin) * push;
    const y = dot.y * push;
    const depth = Math.min(1, Math.max(0, (y * tiltSin + z * tiltCos + 1.4) / 2.8));
    ctx.globalAlpha = 0.15 + depth * 0.85;
    ctx.beginPath();
    ctx.arc(half + x * radius, half + (y * tiltCos - z * tiltSin) * radius, 0.4 + depth * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
}

function tick(now: number) {
  const step = Math.min(0.05, Math.max(0, (now - last) / 1000));
  last = now;
  const target = heard();
  // Quick to rise with a word, slower to settle after it.
  level += (target - level) * (target > level ? 0.3 : 0.1);
  speed += (SPEED[props.state] - speed) * 0.05;
  clock += step * speed;
  draw();
  frame = requestAnimationFrame(tick);
}

/** Runs the loop, or under reduced motion draws one resting sphere. */
function restart() {
  cancelAnimationFrame(frame);
  if (still?.matches) {
    level = 0;
    clock = 0;
    draw();
    return;
  }
  last = performance.now();
  frame = requestAnimationFrame(tick);
}

// After the class change, so the colour read is the new state's.
watch(() => props.state, () => { if (still?.matches) draw(); }, { flush: 'post' });

onMounted(() => {
  still = window.matchMedia('(prefers-reduced-motion: reduce)');
  still.addEventListener('change', restart);
  resized = new ResizeObserver(() => draw());
  if (canvas.value) resized.observe(canvas.value);
  restart();
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame);
  still?.removeEventListener('change', restart);
  resized?.disconnect();
});
</script>

<template>
  <canvas ref="canvas" class="live-visual" :class="state" aria-hidden="true" />
</template>

<style scoped>
.live-visual { display: block; width: 8rem; height: 8rem; color: var(--muted); }
.live-visual.listening { color: var(--tool); }
/* Mixed with the text colour, so it holds its contrast in light and dark. */
.live-visual.speaking { color: color-mix(in srgb, #4a7bea 78%, var(--fg)); }
.live-visual.ending { color: var(--fg); }
.live-visual.muted { color: var(--faint); }
</style>
