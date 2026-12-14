<script setup lang="ts">
import { t } from '../i18n/i18n.ts';
/**
 * A native modal dialog, open for as long as it is mounted. Escape and a click
 * on a card's backdrop request closing it. Given a `title`, it is a card: an icon, the
 * title and a line under it, and a close button, over the slot; the slot then
 * holds the body (`.modal-body`) and its `.dialog-actions` footer. Without
 * one, the slot draws everything (the camera, the library, settings).
 */
import { onMounted, ref } from 'vue';
import Icon from './Icon.vue';

const props = defineProps<{ labelledby: string, title?: string, subtitle?: string, icon?: string, danger?: boolean }>();
const emit = defineEmits<{ close: [] }>();
const el = ref<HTMLDialogElement>();

onMounted(() => el.value?.showModal());
// The native close (Escape) must not also reach the page's Escape handling.
function onCancel(e: Event) { e.preventDefault(); emit('close'); }

// Native backdrop events target the dialog itself. Coordinates distinguish the
// backdrop from the dialog's own padding, and both ends must be outside so a
// drag or text selection that ends on the backdrop cannot dismiss the card.
let backdropPointer: number | undefined;
function outsideCard(e: MouseEvent) {
  const rect = el.value?.getBoundingClientRect();
  return !!rect && (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom);
}
function onPointerDown(e: PointerEvent) {
  backdropPointer = props.title && e.isPrimary && e.button === 0 && outsideCard(e) ? e.pointerId : undefined;
}
function onBackdropClick(e: MouseEvent) {
  const close = backdropPointer !== undefined && outsideCard(e);
  backdropPointer = undefined;
  if (close) { e.stopPropagation(); emit('close'); }
}
function onPointerCancel() { backdropPointer = undefined; }
</script>

<template>
  <dialog ref="el" :class="{ 'modal-card': title, 'modal-danger': danger }" :aria-labelledby="labelledby" @cancel="onCancel" @keydown.esc.stop
          @pointerdown="onPointerDown" @click="onBackdropClick" @pointercancel="onPointerCancel">
    <header v-if="title" class="modal-head">
      <span v-if="icon" class="modal-icon" aria-hidden="true"><Icon :name="icon" size="1.125rem" /></span>
      <div class="modal-titles">
        <h2 :id="labelledby">{{ title }}</h2>
        <p v-if="subtitle" class="modal-sub">{{ subtitle }}</p>
      </div>
      <button type="button" class="icon-btn modal-close" :aria-label="t('Close')" :title="t('Close')" @click="emit('close')">
        <Icon name="x" size="1rem" />
      </button>
    </header>
    <slot />
  </dialog>
</template>
