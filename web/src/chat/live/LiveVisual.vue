<script setup lang="ts">
/**
 * The voice call's picture: the Peyk mark come alive. The satellite circles, and
 * the voice ripples the ring and swells the body in its middle. Decorative: the
 * status line under it says the same in words.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { drawOrbit } from '../../ui/orbit.ts';

const props = defineProps<{
  state: 'connecting' | 'listening' | 'speaking' | 'muted' | 'ending';
  levels: () => { input: number; output: number };
}>();

const canvas = ref<HTMLCanvasElement>();

const SPEED = { connecting: 1.6, listening: 0.65, speaking: 1.15, muted: 0.12, ending: 0.65 } as const;
/** Where the satellite rests: up and to the right, as in the mark. */
const REST = -Math.PI / 4;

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

  // Published for a theme whose own satellite flies in and lands on this one,
  // so the moon does not jump when they swap.
  el.dataset.angle = String(REST + clock * 0.9);
  // Connecting: the ring is still being drawn behind the satellite.
  const drawing = props.state === 'connecting' && !still?.matches;
  drawOrbit(ctx, {
    x: size / 2,
    y: size / 2,
    radius: size * 0.34,
    angle: REST + clock * 0.9,
    gap: 1.3,
    drawn: drawing ? 0.55 + 0.45 * Math.sin(clock * 2) : 1,
    line: size * 0.05,
    satellite: size * 0.055 * (1 + level * 0.35),
    core: size * 0.095 * (1 + level * 0.7),
    wave: level * size * 0.055,
    phase: clock * 9,
  }, getComputedStyle(el).color);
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

/** Runs the loop, or under reduced motion draws the mark at rest. */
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
.live-visual.listening { color: var(--fg); }
/* Mixed with the text colour, so it holds its contrast in light and dark. */
.live-visual.speaking { color: color-mix(in srgb, var(--brand) 88%, var(--fg)); }
.live-visual.ending { color: var(--fg); }
.live-visual.muted { color: var(--faint); }
</style>
