<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { APP_NAME } from '../../../shared/brand.ts';
import { drawOrbit } from '../ui/orbit.ts';

const props = defineProps<{ busy?: boolean, error?: boolean }>();
const canvas = ref<HTMLCanvasElement>();
const scene = ref<HTMLElement>();
let frame = 0, last = 0, clock = 0, speed = .45, level = .07, started = 0, pulse = 0, errorAt = 0;
let reduced: MediaQueryList;
let scheme: MediaQueryList;
let resize: ResizeObserver;
let theme: MutationObserver;
let dprQuery: MediaQueryList | undefined;

function paint(now: number) {
  const el = canvas.value, host = scene.value;
  if (!el || !host) return;
  const rect = el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const width = rect.width, height = rect.height;
  if (!width || !height) return;
  if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
    el.width = Math.round(width * dpr); el.height = Math.round(height * dpr);
  }
  const ctx = el.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const small = host.clientWidth <= 640;
  const x = small ? width / 2 : width * .17, y = small ? 0 : height / 2;
  const form = host.querySelector('.login-card')?.getBoundingClientRect();
  const limit = form ? form.left - rect.left - x - 48 : Infinity;
  const radius = small ? Math.min(130, width * .38) : Math.max(0, Math.min(height * .4, limit));
  const dt = last ? Math.min((now - last) / 1000, .05) : 0;
  last = now;
  const typing = Math.max(0, 1 - (now - pulse) / 350);
  const targetSpeed = props.error ? .05 : props.busy ? 3 : typing ? .9 : .45;
  const targetLevel = props.error ? 0 : props.busy ? .35 : Math.max(.07, typing * .9);
  speed += (targetSpeed - speed) * .1;
  level += (targetLevel - level) * (targetLevel > level ? .35 : .1);
  if (!reduced.matches) clock += dt * speed;
  const shakeAge = (now - errorAt) / 450;
  const shake = props.error && !reduced.matches && shakeAge < 1 ? 7 * (1 - shakeAge) * Math.sin(shakeAge * Math.PI * 6) : 0;
  const styles = getComputedStyle(host);
  drawOrbit(ctx, { x: x + shake, y, radius, angle: -Math.PI / 4 + clock * .7,
    gap: props.error ? 1.4 : .5, line: 2 + radius * .045, satellite: 7 + radius * .045,
    core: radius * .24, wave: (reduced.matches ? targetLevel : level) * (4 + radius * .025),
    ripples: 9, phase: clock * 9,
    drawn: reduced.matches ? 1 : props.busy ? .55 + .4 * Math.sin(clock * 1.6) : Math.min(1, (now - started) / 700)
  }, styles.getPropertyValue(props.error ? '--err' : '--brand').trim());
}
function tick(now: number) { paint(now); frame = requestAnimationFrame(tick); }
function refresh() {
  cancelAnimationFrame(frame); last = 0;
  if (reduced.matches) paint(performance.now());
  else frame = requestAnimationFrame(tick);
}
function watchDpr() {
  dprQuery?.removeEventListener('change', watchDpr);
  dprQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  dprQuery.addEventListener('change', watchDpr);
  refresh();
}
function input() { pulse = performance.now(); if (reduced.matches) paint(pulse); }
watch(() => props.error, value => { if (value) errorAt = performance.now(); refresh(); });
watch(() => props.busy, () => refresh());
onMounted(() => {
  started = performance.now(); reduced = matchMedia('(prefers-reduced-motion: reduce)');
  reduced.addEventListener('change', refresh);
  scheme = matchMedia('(prefers-color-scheme: dark)'); scheme.addEventListener('change', refresh);
  resize = new ResizeObserver(refresh); resize.observe(scene.value!);
  theme = new MutationObserver(refresh); theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
  watchDpr();
});
onBeforeUnmount(() => {
  cancelAnimationFrame(frame); resize.disconnect(); theme.disconnect();
  reduced.removeEventListener('change', refresh); scheme.removeEventListener('change', refresh); dprQuery?.removeEventListener('change', watchDpr);
});
</script>

<template>
  <div id="login" ref="scene" @input="input">
    <div class="login-scene">
      <canvas ref="canvas" class="login-orbit" aria-hidden="true" />
      <div class="login-column">
        <div class="login-wordmark">{{ APP_NAME }}</div>
        <slot />
      </div>
    </div>
  </div>
</template>
