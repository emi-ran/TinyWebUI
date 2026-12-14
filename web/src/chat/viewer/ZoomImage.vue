<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ src: string, name: string }>();
const frame = ref<HTMLDivElement>();
const picture = ref<HTMLImageElement>();
const scale = ref(1);
const x = ref(0);
const y = ref(0);
let observer: ResizeObserver | undefined;
const touch = ref(false);

function reset() {
  scale.value = 1;
  x.value = y.value = 0;
  previous = null;
}
watch(() => props.src, reset);
onMounted(() => {
  observer = new ResizeObserver(reset);
  if (frame.value) observer.observe(frame.value);
});
onUnmounted(() => observer?.disconnect());

// Transforms leave the fitted dimensions intact. Clamp each axis separately
// so the short side stays centred until it too fills the viewer.
function limits() {
  const box = frame.value!;
  const img = picture.value!;
  return {
    dx: Math.max(0, (img.offsetWidth * scale.value - box.clientWidth) / 2),
    dy: Math.max(0, (img.offsetHeight * scale.value - box.clientHeight) / 2),
  };
}
function clamp(n: number, limit: number) {
  return Math.max(-limit, Math.min(n, limit));
}
function follow(e: PointerEvent | MouseEvent) {
  if (scale.value === 1 || touch.value) return;
  const r = frame.value!.getBoundingClientRect();
  const { dx, dy } = limits();
  x.value = dx * clamp(1 - 2 * (e.clientX - r.left) / r.width, 1);
  y.value = dy * clamp(1 - 2 * (e.clientY - r.top) / r.height, 1);
}
function toggle(e: MouseEvent) {
  if (e.detail && touch.value) return;
  if (scale.value > 1) return reset();
  scale.value = 2;
  if (e.detail) follow(e);
}

function gesture(points: TouchList) {
  const a = points[0];
  const b = points[1] ?? a;
  const r = frame.value!.getBoundingClientRect();
  return {
    cx: (a.clientX + b.clientX - r.left - r.right) / 2,
    cy: (a.clientY + b.clientY - r.top - r.bottom) / 2,
    distance: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
  };
}
let previous: ReturnType<typeof gesture> | null = null;
function begin(e: TouchEvent) {
  previous = e.touches.length ? gesture(e.touches) : null;
}
function move(e: TouchEvent) {
  const from = previous;
  begin(e);
  const to = previous;
  if (!from || !to) return;
  const old = scale.value;
  if (from.distance) scale.value = Math.max(1, Math.min(5, old * to.distance / from.distance));
  // Keep the same image point under the moving midpoint, even at the zoom limits.
  const { dx, dy } = limits();
  x.value = clamp(to.cx + (x.value - from.cx) * scale.value / old, dx);
  y.value = clamp(to.cy + (y.value - from.cy) * scale.value / old, dy);
}
</script>

<template>
  <div ref="frame" class="viewer-body is-image" @pointerdown="touch = $event.pointerType === 'touch'"
       @pointermove="follow" @touchstart="begin" @touchmove.prevent="move" @touchend="begin" @touchcancel="begin">
    <img ref="picture" :src="src" :alt="name" :class="{ 'is-figure': src.startsWith('data:image/svg+xml'), zoomed: scale > 1 }"
         :style="{ transform: `translate(${x}px, ${y}px) scale(${scale})` }"
         draggable="false" role="button" tabindex="0" :aria-label="scale > 1 ? t('Fit image') : t('Zoom in')"
         @click="toggle" @keydown.enter.prevent="picture?.click()" @keydown.space.prevent="picture?.click()">
  </div>
</template>

<style scoped>
.viewer-body.is-image { overflow: clip; touch-action: none; user-select: none; }
img { cursor: zoom-in; }
img.zoomed { cursor: zoom-out; }
</style>
