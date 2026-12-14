<script setup lang="ts">
/**
 * One editing mode over a picture. Markup and crop are done here and handed back
 * as a new picture; erase and comment hand back the picture, a marked copy and
 * the words to ask the image model with.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { SHAPES, dragCrop, drawMarks, drawPins, markAt, moved, outline, startCrop, type Handle, type Mark, type Point, type Rect, type Shape } from '../../core/image_edit.ts';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

export type EditMode = 'markup' | 'crop' | 'erase' | 'comment';

const props = defineProps<{ src: string, mode: EditMode, working?: boolean }>();
const emit = defineEmits<{ save: [picture: Blob], ask: [prompt: string, pictures: Blob[]], cancel: [] }>();

const COLORS = ['#ffffff', '#6b7280', '#92400e', '#dc2626', '#f97316', '#f59e0b', '#16a34a', '#0d9488', '#06b6d4', '#2563eb', '#4f46e5', '#9333ea', '#db2777'];
const RATIOS: [string, number | null][] = [[t('Free'), null], ['1:1', 1], ['3:4', 3 / 4], ['9:16', 9 / 16], ['4:3', 4 / 3], ['16:9', 16 / 9]];
// Seen through on screen, near solid in the copy the model gets.
const PAINT = '#2f8fff';

const tool = ref<'select' | 'pen' | 'text' | 'shape' | 'eraser'>('pen');
const shape = ref<Shape>('arrow');
const color = ref('#dc2626');
const thickness = ref(props.mode === 'erase' ? 45 : 8);
const panel = ref<'shapes' | 'colors' | null>(null);

// --- the picture, and how large it is drawn ---
const image = new Image();
const size = ref({ w: 0, h: 0 });
const failed = ref(false);
const stage = ref<HTMLElement>();
const room = ref({ w: 0, h: 0 });
const scale = computed(() => (size.value.w && room.value.w ? Math.min(room.value.w / size.value.w, room.value.h / size.value.h) : 0));
/** One screen-independent unit: widths and text sizes follow the picture's own size. */
const unit = computed(() => Math.max(size.value.w, size.value.h) / 1000);

let watcher: ResizeObserver | undefined;
onMounted(() => {
  image.onload = () => { size.value = { w: image.naturalWidth, h: image.naturalHeight }; crop.value = startCrop(size.value.w, size.value.h, null); };
  image.onerror = () => { failed.value = true; };
  image.src = props.src;
  watcher = new ResizeObserver(([entry]) => { room.value = { w: entry.contentRect.width, h: entry.contentRect.height }; });
  watcher.observe(stage.value!);
});
onBeforeUnmount(() => watcher?.disconnect());

// --- marks, with undo and redo ---
const marks = ref<Mark[]>([]);
const past = ref<Mark[][]>([]);
const future = ref<Mark[][]>([]);
/** The mark being drawn or moved, before it counts as a step. */
const live = ref<Mark[] | null>(null);
const shown = computed(() => live.value ?? marks.value);
function commit(next: Mark[]) {
  past.value = [...past.value, marks.value];
  future.value = [];
  marks.value = next;
}
function undo() {
  const last = past.value.at(-1);
  if (!last) return;
  future.value = [marks.value, ...future.value];
  past.value = past.value.slice(0, -1);
  marks.value = last;
}
function redo() {
  const next = future.value[0];
  if (!next) return;
  past.value = [...past.value, marks.value];
  future.value = future.value.slice(1);
  marks.value = next;
}

// Ctrl/Cmd+Z undoes, Ctrl+Y or Ctrl+Shift+Z redoes; a text box keeps its own.
function onShortcut(e: KeyboardEvent) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || live.value) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  if ((e.target as Element).matches?.('input:not([type="range"], [type="color"]), textarea')) return;
  e.preventDefault();
  if (key === 'y' || e.shiftKey) redo();
  else undo();
}
onMounted(() => window.addEventListener('keydown', onShortcut));
onBeforeUnmount(() => window.removeEventListener('keydown', onShortcut));

const canvas = ref<HTMLCanvasElement>();
watch([shown, size], () => {
  const el = canvas.value;
  if (!el) return;
  const ctx = el.getContext('2d')!;
  // Resized only for a new picture: resizing on every stroke point would reallocate it.
  if (el.width !== size.value.w || el.height !== size.value.h) { el.width = size.value.w; el.height = size.value.h; }
  else ctx.clearRect(0, 0, el.width, el.height);
  drawMarks(ctx, shown.value);
}, { flush: 'post' });

// --- crop ---
const crop = ref<Rect>({ x: 0, y: 0, w: 0, h: 0 });
const ratio = ref<number | null>(null);
function pickRatio(value: number | null) {
  ratio.value = value;
  crop.value = startCrop(size.value.w, size.value.h, value);
}
const cropStyle = computed(() => ({
  left: `${crop.value.x * scale.value}px`, top: `${crop.value.y * scale.value}px`,
  width: `${crop.value.w * scale.value}px`, height: `${crop.value.h * scale.value}px`
}));

// --- comments ---
const pins = ref<(Point & { text: string })[]>([]);
const pinList = ref<HTMLElement>();
async function addPin(at: Point) {
  pins.value.push({ ...at, text: '' });
  await nextTick();
  pinList.value?.querySelector<HTMLInputElement>('li:last-child input')?.focus();
}

// --- typing text onto the picture ---
const typing = ref<{ at: Point, text: string } | null>(null);
const typingBox = ref<HTMLInputElement>();
const textSize = computed(() => (16 + thickness.value * 2) * unit.value);
function placeText() {
  const entry = typing.value;
  typing.value = null;
  if (entry?.text.trim()) commit([...marks.value, { kind: 'text', at: entry.at, text: entry.text.trim(), color: color.value, size: textSize.value }]);
}

// --- pointer ---
const surface = ref<HTMLElement>();
const pointOf = (e: MouseEvent): Point => {
  const box = surface.value!.getBoundingClientRect();
  return { x: (e.clientX - box.left) / scale.value, y: (e.clientY - box.top) / scale.value };
};
let drag: { id: number, from: Point, index: number, rect: Rect, handle: Handle } | null = null;

function press(e: PointerEvent) {
  if (!e.isPrimary || e.button !== 0 || !scale.value) return;
  const from = pointOf(e);
  panel.value = null;
  if (props.mode === 'comment') return;
  if (props.mode === 'markup' && tool.value === 'text') return;
  const handle = ((e.target as HTMLElement).dataset.handle ?? '') as Handle | '';
  if (props.mode === 'crop' && !handle) return;
  drag = { id: e.pointerId, from, index: -1, rect: crop.value, handle: handle || 'move' };
  surface.value!.setPointerCapture(e.pointerId);
  if (props.mode === 'crop') return;
  const width = thickness.value * unit.value;
  if (props.mode === 'erase' || tool.value === 'pen') {
    live.value = [...marks.value, { kind: 'pen', points: [from], color: props.mode === 'erase' ? PAINT : color.value, width }];
  } else if (tool.value === 'shape') {
    live.value = [...marks.value, { kind: 'shape', shape: shape.value, a: from, b: from, color: color.value, width }];
  } else if (tool.value === 'eraser') {
    live.value = [...marks.value];
    rub(from);
  } else {
    drag.index = markAt(marks.value, from, 14 / scale.value);
  }
}

function rub(at: Point) {
  const index = markAt(live.value!, at, 14 / scale.value);
  if (index >= 0) live.value = live.value!.filter((_, i) => i !== index);
}

function move(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  const to = pointOf(e);
  if (props.mode === 'crop') {
    crop.value = dragCrop(drag.rect, drag.handle, to.x - drag.from.x, to.y - drag.from.y, size.value.w, size.value.h, ratio.value);
    return;
  }
  if (props.mode === 'markup' && tool.value === 'eraser') { rub(to); return; }
  if (props.mode === 'markup' && tool.value === 'select') {
    if (drag.index >= 0) live.value = marks.value.map((m, i) => (i === drag!.index ? moved(m, to.x - drag!.from.x, to.y - drag!.from.y) : m));
    return;
  }
  const mark = live.value?.at(-1);
  if (mark?.kind === 'pen') live.value = [...marks.value, { ...mark, points: [...mark.points, to] }];
  else if (mark?.kind === 'shape') live.value = [...marks.value, { ...mark, b: to }];
}

function release(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  drag = null;
  const next = live.value;
  live.value = null;
  if (!next) return;
  const last = next.at(-1);
  // A tap with the shape tool leaves nothing behind.
  if (last?.kind === 'shape' && Math.hypot(last.b.x - last.a.x, last.b.y - last.a.y) * scale.value < 6) return;
  if (next.length !== marks.value.length || next.some((m, i) => m !== marks.value[i])) commit(next);
}

// Text and pins go in on a click, which a phone lets open its keyboard.
async function tap(e: MouseEvent) {
  if (!scale.value) return;
  if (props.mode === 'comment') { await addPin(pointOf(e)); return; }
  if (props.mode !== 'markup' || tool.value !== 'text' || e.target === typingBox.value) return;
  if (typing.value) placeText();
  typing.value = { at: pointOf(e), text: '' };
  await nextTick();
  typingBox.value?.focus();
}

// --- the result ---
const canFinish = computed(() => {
  if (!size.value.w || props.working) return false;
  if (props.mode === 'crop') return crop.value.w < size.value.w - 1 || crop.value.h < size.value.h - 1;
  if (props.mode === 'comment') return pins.value.some((p) => p.text.trim());
  return marks.value.length > 0 || !!typing.value?.text.trim();
});

function picture(area: Rect, paint?: (ctx: CanvasRenderingContext2D) => void): Promise<Blob> {
  const el = document.createElement('canvas');
  el.width = Math.max(1, Math.round(area.w));
  el.height = Math.max(1, Math.round(area.h));
  const ctx = el.getContext('2d')!;
  ctx.drawImage(image, area.x, area.y, area.w, area.h, 0, 0, el.width, el.height);
  paint?.(ctx);
  return new Promise((resolve, reject) => el.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t('Could not save the picture.')))), 'image/png'));
}

async function finish() {
  if (typing.value) placeText();
  const whole = { x: 0, y: 0, ...size.value };
  try {
    if (props.mode === 'crop') { emit('save', await picture(crop.value)); return; }
    if (props.mode === 'markup') { emit('save', await picture(whole, (ctx) => drawMarks(ctx, marks.value))); return; }
    if (props.mode === 'erase') {
      const marked = await picture(whole, (ctx) => { ctx.globalAlpha = .85; drawMarks(ctx, marks.value); });
      emit('ask', 'Erase what is painted over in blue in the second picture from the first picture, and fill that area to match its surroundings. Keep everything else exactly as it is. The blue paint only marks the area and must not appear in the result.', [await picture(whole), marked]);
      return;
    }
    const noted = pins.value.filter((p) => p.text.trim());
    const marked = await picture(whole, (ctx) => drawPins(ctx, noted, 18 * unit.value));
    const list = noted.map((p, i) => `${i + 1}. ${p.text.trim()}`).join('\n');
    emit('ask', `Edit the first picture as these notes say. The numbered pins in the second picture only show where each note applies and must not appear in the result. Keep everything else as it is.\n\n${list}`, [await picture(whole), marked]);
  } catch { failed.value = true; }
}

const preview = (name: Shape) => outline(name, { x: 4, y: name === 'line' || name === 'arrow' ? 20 : 4 }, { x: 20, y: name === 'line' || name === 'arrow' ? 4 : 20 })
  .map((line) => line.map((p) => `${p.x},${p.y}`).join(' '));
const TOOLS = [['select', 'cursor', t('Move')], ['pen', 'pen', t('Draw')], ['text', 'textTool', t('Text')]] as const;
</script>

<template>
  <div class="editor">
    <div class="editor-stage">
      <div ref="stage" class="editor-room">
        <p v-if="failed" class="viewer-msg" role="alert">{{ t("Couldn't edit this picture.") }}</p>
        <div v-else-if="scale" ref="surface" class="editor-surface" :class="`for-${mode}`"
             :style="{ width: `${size.w * scale}px`, height: `${size.h * scale}px` }"
             @pointerdown="press" @pointermove="move" @pointerup="release" @pointercancel="release" @click="tap">
          <img :src="src" alt="" draggable="false">
          <canvas v-show="mode === 'markup' || mode === 'erase'" ref="canvas" :class="{ paint: mode === 'erase' }" />
          <div v-if="mode === 'crop'" class="crop" :style="cropStyle" data-handle="move">
            <span v-for="h in ['nw', 'ne', 'sw', 'se']" :key="h" class="crop-handle" :class="h" :data-handle="h" />
          </div>
          <span v-for="(p, i) in (mode === 'comment' ? pins : [])" :key="i" class="pin" :style="{ left: `${p.x * scale}px`, top: `${p.y * scale}px` }">{{ i + 1 }}</span>
          <input v-if="typing" ref="typingBox" v-model="typing.text" class="editor-text" :aria-label="t('Text to add')"
                 :style="{ left: `${typing.at.x * scale}px`, top: `${typing.at.y * scale}px`, color, fontSize: `${textSize * scale}px` }"
                 @pointerdown.stop @click.stop @blur="placeText" @keydown.enter.prevent="placeText" @keydown.esc.stop.prevent="typing = null">
        </div>
      </div>
    </div>

    <ol v-if="mode === 'comment' && pins.length" ref="pinList" class="pin-list">
      <li v-for="(p, i) in pins" :key="i">
        <span class="pin-number">{{ i + 1 }}</span>
        <input v-model="p.text" :aria-label="t('Comment {n}', { n: i + 1 })" :placeholder="t('What should change here?')">
        <button type="button" class="icon-btn" :aria-label="t('Remove comment {n}', { n: i + 1 })" @click="pins.splice(i, 1)"><Icon name="x" /></button>
      </li>
    </ol>

    <div class="editor-bar">
      <Transition name="editor-pop">
        <div v-if="panel === 'shapes'" class="editor-panel shapes">
          <button v-for="s in SHAPES" :key="s" type="button" :aria-label="t(s)" :title="t(s)" :aria-pressed="shape === s" @click="shape = s; tool = 'shape'; panel = null">
            <svg viewBox="0 0 24 24" aria-hidden="true"><polyline v-for="(line, i) in preview(s)" :key="i" :points="line" /></svg>
          </button>
        </div>
        <div v-else-if="panel === 'colors'" class="editor-panel colors">
          <label class="swatch custom" :title="t('Custom color')"><input v-model="color" type="color" :aria-label="t('Custom color')"></label>
          <button v-for="c in COLORS" :key="c" type="button" class="swatch" :style="{ background: c }" :aria-label="c" :aria-pressed="color === c" @click="color = c; panel = null" />
        </div>
      </Transition>

      <input v-if="mode === 'erase' || (mode === 'markup' && tool !== 'eraser' && tool !== 'select')" v-model.number="thickness"
             class="editor-size" type="range" :min="mode === 'erase' ? 10 : 2" :max="mode === 'erase' ? 120 : 40" :aria-label="t('Size')">

      <div class="editor-tools" role="toolbar">
        <template v-if="mode === 'markup'">
          <button v-for="[id, icon, label] in TOOLS" :key="id" type="button" class="icon-btn" :aria-label="label" :title="label" :aria-pressed="tool === id" @click="tool = id; panel = null"><Icon :name="icon" /></button>
          <button type="button" class="icon-btn" :aria-label="t('Shapes')" :title="t('Shapes')" :aria-pressed="tool === 'shape'" :aria-expanded="panel === 'shapes'" @click="panel = panel === 'shapes' ? null : 'shapes'"><Icon name="shapes" /></button>
          <button type="button" class="icon-btn" :aria-label="t('Color')" :title="t('Color')" :aria-expanded="panel === 'colors'" @click="panel = panel === 'colors' ? null : 'colors'"><span class="swatch current" :style="{ background: color }" /></button>
          <button type="button" class="icon-btn" :aria-label="t('Eraser')" :title="t('Eraser')" :aria-pressed="tool === 'eraser'" @click="tool = 'eraser'; panel = null"><Icon name="eraser" /></button>
        </template>
        <template v-if="mode === 'crop'">
          <button v-for="[label, value] in RATIOS" :key="label" type="button" class="ratio" :aria-pressed="ratio === value" @click="pickRatio(value)">{{ label }}</button>
        </template>
        <template v-if="mode === 'markup' || mode === 'erase'">
          <button type="button" class="icon-btn" :aria-label="t('Undo')" :title="t('Undo')" :disabled="!past.length" @click="undo"><Icon name="undo" /></button>
          <button type="button" class="icon-btn" :aria-label="t('Redo')" :title="t('Redo')" :disabled="!future.length" @click="redo"><Icon name="redo" /></button>
        </template>
        <span class="editor-end">
          <button type="button" class="primary editor-go" :disabled="!canFinish" @click="finish">{{ mode === 'markup' || mode === 'crop' ? t('Save') : t('Send') }}</button>
          <button type="button" class="icon-btn" :aria-label="t('Cancel editing')" :title="t('Cancel')" @click="emit('cancel')"><Icon name="x" /></button>
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.editor { flex: 1; min-height: 0; display: flex; flex-direction: column; background: color-mix(in srgb, var(--fg) 6%, var(--bg)); }
.editor-stage { flex: 1; min-height: 6rem; display: flex; padding: 1rem; }
.editor-room { flex: 1; min-width: 0; position: relative; overflow: hidden; }
.editor-surface { position: absolute; inset: 0; margin: auto; touch-action: none; user-select: none; cursor: crosshair; }
.editor-surface.for-crop { cursor: default; overflow: hidden; }
.editor-surface img, .editor-surface canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
.editor-surface img { pointer-events: none; }
.editor-surface canvas.paint { opacity: .5; }

.crop { position: absolute; border: 1.5px solid #fff; box-shadow: 0 0 0 100vmax rgb(0 0 0 / 55%); cursor: move; }
.crop-handle { position: absolute; width: 2rem; height: 2rem; }
.crop-handle::after { content: ''; pointer-events: none; position: absolute; width: 1rem; height: 1rem; border: 0 solid #fff; }
.crop-handle.nw { left: 0; top: 0; cursor: nwse-resize; }
.crop-handle.ne { right: 0; top: 0; cursor: nesw-resize; }
.crop-handle.sw { left: 0; bottom: 0; cursor: nesw-resize; }
.crop-handle.se { right: 0; bottom: 0; cursor: nwse-resize; }
.crop-handle.nw::after { left: 0; top: 0; border-width: 4px 0 0 4px; }
.crop-handle.ne::after { right: 0; top: 0; border-width: 4px 4px 0 0; }
.crop-handle.sw::after { left: 0; bottom: 0; border-width: 0 0 4px 4px; }
.crop-handle.se::after { right: 0; bottom: 0; border-width: 0 4px 4px 0; }

.pin, .pin-number {
  display: grid; place-items: center; width: 1.5rem; height: 1.5rem; border-radius: 50%;
  background: #dc2626; color: #fff; font-size: var(--fs-meta); font-weight: 700;
}
.pin { position: absolute; translate: -50% -50%; border: 2px solid #fff; pointer-events: none; }
.pin-list { flex: none; max-height: 9rem; overflow: auto; margin: 0; padding: .5rem .75rem; list-style: none; border-top: 1px solid var(--line); background: var(--bg); }
.pin-list li { display: flex; align-items: center; gap: .5rem; padding: .125rem 0; }
.pin-number { flex: none; }
.pin-list input { flex: 1; min-width: 0; }

.editor-text {
  position: absolute; translate: 0 -50%; min-width: 8ch; max-width: 100%; padding: 0; border: 0; border-bottom: 1px dashed currentColor; border-radius: 0;
  background: transparent; font-family: system-ui, sans-serif; font-weight: 600; line-height: 1.1;
}

.editor-bar { position: relative; flex: none; display: flex; flex-direction: column; align-items: center; gap: .5rem; padding: .5rem; border-top: 1px solid var(--line); background: var(--bg); }
.editor-tools { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: .25rem; width: 100%; }
.editor-tools [aria-pressed="true"] { background: color-mix(in srgb, var(--fg) 14%, var(--bg)); color: var(--fg); }
.ratio { min-height: var(--tap); padding: 0 .625rem; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--muted); font-size: var(--fs-small); }
.editor-end { display: inline-flex; align-items: center; gap: .25rem; margin-left: .5rem; }
.editor-go { min-height: var(--tap); padding: 0 1rem; }
.editor-size { width: min(16rem, 80%); }
.editor-panel {
  position: absolute; bottom: calc(100% + .5rem); left: 50%; translate: -50% 0; z-index: 2;
  display: grid; gap: .375rem; padding: .625rem; width: max-content;
  border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raise);
}
.editor-panel.shapes { grid-template-columns: repeat(4, var(--tap)); }
.editor-panel.colors { grid-template-columns: repeat(7, 1.75rem); }
.editor-panel.shapes button { display: grid; place-items: center; height: var(--tap); padding: 0; border: 0; border-radius: var(--r-sm); background: transparent; color: var(--fg); }
.editor-panel.shapes button[aria-pressed="true"] { background: color-mix(in srgb, var(--fg) 14%, var(--bg)); }
.editor-panel svg { width: 1.5rem; height: 1.5rem; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.swatch { display: block; width: 1.75rem; height: 1.75rem; min-height: 0; padding: 0; border: 1px solid rgb(255 255 255 / 35%); border-radius: 50%; cursor: pointer; }
.swatch[aria-pressed="true"] { outline: 2px solid var(--accent); outline-offset: 2px; }
.swatch.current { width: 1.25rem; height: 1.25rem; }
.swatch.custom { position: relative; overflow: hidden; background: conic-gradient(#ef4444, #f59e0b, #22c55e, #06b6d4, #3b82f6, #a855f7, #ef4444); }
.swatch.custom input { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.editor-pop-enter-active, .editor-pop-leave-active { transition: opacity .12s ease, transform .12s ease; }
.editor-pop-enter-from, .editor-pop-leave-to { opacity: 0; transform: translateY(.375rem); }
@media (prefers-reduced-motion: reduce) { .editor-pop-enter-active, .editor-pop-leave-active { transition: none; } }
</style>
