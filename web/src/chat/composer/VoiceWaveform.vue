<script setup lang="ts">
/**
 * The sound of a voice message while it is recorded: thin bars that follow the
 * microphone level, newest on the right, older ones moving left. The recorder
 * owns the stream and its tracks; this only reads them through an AnalyserNode
 * that is never connected to the speakers, and it closes its own AudioContext
 * when the stream goes away. Without an AudioContext the box stays empty.
 *
 * The level is taken on a dB scale, not linearly: speech is a small fraction of
 * full scale, so a linear height would leave it a flat line at normal volume.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{ stream: MediaStream | null }>();

const BAR = 3; // css px
const GAP = 2; // css px
const MIN_BAR = 3; // silence reads as a dotted line
const MAX_BAR = 18; // inside the 22px strip, so a loud bar is never cut flat
const STEP_MS = 70; // one bar per step
const STATIC_MS = 250; // reduced motion: at most four updates a second
const KEEP = 256; // more history than any width shows
const FLOOR_DB = -60; // quieter than this is silence
const CEIL_DB = -10; // louder than this is full height
const STATIC_BARS = 5;
const STATIC_SHAPE = [0.55, 0.8, 1, 0.8, 0.55];
const FFT_SIZE = 2048; // about 43 ms of samples at 48 kHz

const canvas = ref<HTMLCanvasElement | null>(null);
let audio: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let samples: Float32Array<ArrayBuffer> | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let history: number[] = [];
let current = 0;
let lastStatic = 0;
let reduced: MediaQueryList | null = null;
let observer: ResizeObserver | null = null;

/** The RMS of a block of samples, as a 0..1 height on a dB scale. */
function levelOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  const rms = Math.sqrt(sum / buf.length);
  const db = 20 * Math.log10(Math.max(rms, 1e-6));
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)));
}

function tick(): void {
  if (analyser && samples) {
    analyser.getFloatTimeDomainData(samples);
    current = levelOf(samples);
  }
  if (reduced?.matches) {
    const now = performance.now();
    if (now - lastStatic < STATIC_MS) return;
    lastStatic = now;
  } else {
    history.push(current);
    if (history.length > KEEP) history.splice(0, history.length - KEEP);
  }
  draw();
}

function draw(): void {
  const cv = canvas.value;
  if (!cv || !audio) return;
  const g = cv.getContext('2d');
  if (!g) return;

  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (cv.width !== pw || cv.height !== ph) {
    cv.width = pw;
    cv.height = ph;
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);

  // Fewer bars on a narrow box: the count follows the width, so nothing spills.
  const fit = Math.floor((w + GAP) / (BAR + GAP));
  if (fit < 1) return;
  const staticMode = reduced?.matches === true;
  const count = staticMode ? Math.min(STATIC_BARS, fit) : fit;
  const span = count * BAR + (count - 1) * GAP;
  // Moving bars sit against the right edge, where new samples arrive; the
  // static cluster is centred.
  const x0 = staticMode ? (w - span) / 2 : w - span;

  g.fillStyle = getComputedStyle(cv).color;
  g.beginPath();
  for (let i = 0; i < count; i++) {
    const t = staticMode
      ? current * STATIC_SHAPE[i]
      : (history[history.length - count + i] ?? 0);
    const bh = MIN_BAR + t * (MAX_BAR - MIN_BAR);
    const x = x0 + i * (BAR + GAP);
    const y = (h - bh) / 2;
    if (typeof g.roundRect === 'function') g.roundRect(x, y, BAR, bh, BAR / 2);
    else g.rect(x, y, BAR, bh);
  }
  g.fill();
}

function clear(): void {
  const cv = canvas.value;
  const g = cv?.getContext('2d');
  if (!cv || !g) return;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cv.width, cv.height);
}

function stop(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  try {
    source?.disconnect();
    analyser?.disconnect();
  } catch {
    // Already disconnected: nothing to undo.
  }
  const closing = audio;
  audio = null;
  analyser = null;
  source = null;
  samples = null;
  history = [];
  current = 0;
  if (closing) {
    try {
      closing.close().catch(() => {});
    } catch {
      // A context that will not close is left to the browser.
    }
  }
  clear();
}

function start(stream: MediaStream | null): void {
  stop();
  if (!stream) return;
  try {
    const Ctor: typeof AudioContext | undefined =
      window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    audio = ctx;
    source = ctx.createMediaStreamSource(stream);
    analyser = ctx.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    samples = new Float32Array(new ArrayBuffer(FFT_SIZE * Float32Array.BYTES_PER_ELEMENT));
    // Read only: the analyser is not connected to ctx.destination.
    source.connect(analyser);
    ctx.resume().catch(() => {});
    timer = setInterval(tick, STEP_MS);
  } catch {
    stop();
  }
}

onMounted(() => {
  reduced = matchMedia('(prefers-reduced-motion: reduce)');
  if (canvas.value) {
    observer = new ResizeObserver(() => draw());
    observer.observe(canvas.value);
  }
  start(props.stream);
});

watch(
  () => props.stream,
  (stream) => start(stream)
);

onBeforeUnmount(() => {
  stop();
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <div class="voice-wave" aria-hidden="true">
    <canvas ref="canvas"></canvas>
  </div>
</template>

<style scoped>
.voice-wave {
  /* A short strip, not the whole row: a long one is mostly dots. */
  flex: 0 1 11rem;
  min-width: 0;
  height: 22px;
  overflow: hidden;
  color: var(--muted);
}
.voice-wave canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
