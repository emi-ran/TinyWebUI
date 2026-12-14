<script setup lang="ts">
/**
 * The drop area of a file page (Space, a project's Files tab): files dropped on
 * the page below its header are handed to the page, which uploads them. The
 * whole area is the target, not the list's column. Only drags that carry files
 * react, so dragged text shows nothing.
 * The overlay sits on this wrapper, not on the scrolling list inside it, so it
 * stays in view while the list is scrolled.
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../../i18n/i18n.ts';
import Icon from '../../ui/Icon.vue';

const props = defineProps<{ enabled: boolean, where: string }>();
const emit = defineEmits<{ drop: [files: File[]] }>();
const active = ref(false);
// dragenter and dragleave fire for every child the pointer crosses, so a plain
// flag would flicker. A count stays right: entering a child raises it before
// leaving the parent lowers it, so the overlay hides only when the pointer is out.
let depth = 0;
const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');
function reset() { depth = 0; active.value = false; }
function enter(e: DragEvent) { if (carriesFiles(e)) depth++; }
function leave(e: DragEvent) { if (!carriesFiles(e)) return; depth = Math.max(0, depth - 1); if (depth === 0) active.value = false; }
// The overlay is decided here, after any control inside has had the event. One
// that takes files itself (the project's composer) has prevented the default by
// now: over it, the page's overlay would promise the wrong place.
function over(e: DragEvent) {
  if (!carriesFiles(e)) return;
  const taken = e.defaultPrevented;
  active.value = props.enabled && !taken;
  if (taken) return;
  // Prevented even when nothing can be uploaded, or the browser would open the file.
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = props.enabled ? 'copy' : 'none';
}
function drop(e: DragEvent) {
  if (!carriesFiles(e)) return;
  reset();
  // A control inside that already took the drop (the project's composer stages
  // its own files) keeps it; the list must not upload the same files too.
  if (e.defaultPrevented) return;
  e.preventDefault();
  if (props.enabled) emit('drop', Array.from(e.dataTransfer?.files || []));
}
// Leaving the window ends the drag outside every element, which the count cannot
// see, and a drag that ends elsewhere sends no drop here. The window clears both.
function windowLeave(e: DragEvent) { if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) reset(); }
onMounted(() => { window.addEventListener('dragleave', windowLeave); window.addEventListener('dragend', reset); window.addEventListener('drop', reset); });
onBeforeUnmount(() => { window.removeEventListener('dragleave', windowLeave); window.removeEventListener('dragend', reset); window.removeEventListener('drop', reset); });
</script>

<template>
  <div class="drop-zone" @dragenter="enter" @dragleave="leave" @dragover="over" @drop="drop">
    <slot />
    <Transition name="drop-fade">
      <div v-if="active" class="drop-overlay" aria-hidden="true">
        <div class="drop-box">
          <Icon name="upload" class="drop-icon" />
          <p class="drop-title">{{ t('Drop files to upload') }}</p>
          <p class="drop-where">{{ where }}</p>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* The one box the overlay covers: it fills the page below the header and does
   not scroll, so the overlay does not scroll away with the list. */
.drop-zone { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }
/* Pointer events pass through, so the overlay never takes the drop from the page under it. */
.drop-overlay { position: absolute; inset: 0; z-index: 3; background: color-mix(in srgb, var(--bg) 88%, transparent); pointer-events: none; }
.drop-box {
  position: absolute; inset: .75rem; display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: .375rem; padding: 1rem; text-align: center; border: 2px dashed var(--muted); border-radius: var(--r-md);
}
.drop-icon { width: 2rem; height: 2rem; color: var(--muted); }
.drop-box p { margin: 0; max-width: 100%; overflow-wrap: anywhere; }
.drop-title { font-size: var(--fs-ui); font-weight: 600; color: var(--fg); }
.drop-where { font-size: var(--fs-small); color: var(--muted); }
.drop-fade-enter-active { transition: opacity 150ms ease-out; }
.drop-fade-leave-active { transition: opacity 120ms ease-in; }
.drop-fade-enter-from, .drop-fade-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .drop-fade-enter-active, .drop-fade-leave-active { transition: none; } }
</style>
