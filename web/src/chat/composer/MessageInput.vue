<script setup lang="ts">
/**
 * The text field of a message box. A phone keyboard (Gboard) only hands an
 * image to an editable element, never to a textarea, so touch devices get a
 * contenteditable that keeps plain text and passes images on as files.
 */
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { t } from '../../i18n/i18n.ts';

const chat = useChat();
const model = defineModel<string>({ required: true });
const props = defineProps<{ placeholder?: string }>();
const emit = defineEmits<{ paste: [ClipboardEvent], files: [File[]] }>();

const touch = matchMedia('(pointer: coarse)').matches;
const el = ref<HTMLElement>();

// An editable keeps one trailing line break of its own.
const read = () => el.value!.innerText.replace(/\n$/, '');
function write() {
  if (touch && el.value && read() !== model.value) el.value.textContent = model.value;
}
// Avoid reading innerText (layout) again when Vue echoes our own input.
let lastInput: string | undefined;
watch(model, value => {
  if (value !== lastInput) nextTick(write);
  lastInput = undefined;
});
// A keyboard can insert an image directly into the editor without a paste event.
let observer: MutationObserver | undefined;
onMounted(() => {
  write();
  if (!touch || !el.value) return;
  observer = new MutationObserver(records => {
    if (records.some(record => record.type === 'attributes' ||
      Array.from(record.addedNodes).some(node => node instanceof Element && (node.matches('img') || node.querySelector('img'))))) takePictures();
  });
  observer.observe(el.value, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
});
onBeforeUnmount(() => observer?.disconnect());

function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = data.files.length ? Array.from(data.files) :
    Array.from(data.items, item => item.getAsFile()).filter((f): f is File => !!f);
  return files.filter(f => f.type.startsWith('image/'));
}

function failed() {
  if (el.value) chat.addError(t('Could not read the pasted image. Try copying the picture again.'));
}

// Local object URLs are allowed as images, not network requests, by the page CSP.
async function stageBlob(img: HTMLImageElement) {
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const context = canvas.getContext('2d');
  if (!context) return failed();
  context.drawImage(img, 0, 0);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve));
  if (!blob) return failed();
  if (el.value) emit('files', [new File([blob], `pasted-${Date.now()}.png`, { type: 'image/png' })]);
}

function takePictures() {
  if (!el.value) return;
  for (const img of el.value.querySelectorAll<HTMLImageElement>('img[src]')) {
    const src = img.src;
    img.remove();
    if (src.startsWith('blob:')) {
      void stageBlob(img).catch(failed);
      continue;
    }
    // Never fetch a remote URL from pasted HTML.
    const m = /^data:(image\/[\w.+-]+)(?:;[^,]*)?;base64,(.*)$/is.exec(src);
    if (!m) { failed(); continue; }
    try {
      const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0));
      emit('files', [new File([bytes], `pasted-${Date.now()}.${m[1].slice(6).replace('jpeg', 'jpg')}`, { type: m[1] })]);
    } catch { failed(); }
  }
}

function onInput() {
  const text = read();
  if (!text) el.value!.textContent = '';
  lastInput = text;
  model.value = text;
}

function onPaste(e: ClipboardEvent) {
  // Preserve mixed file pastes handled by the toolbar. Some IMEs expose
  // files only through DataTransferItem.getAsFile().
  if (!e.clipboardData?.files.length) {
    const files = imageFiles(e.clipboardData);
    if (files.length) {
      e.preventDefault();
      emit('files', files);
      return;
    }
  }
  emit('paste', e);
  if (!touch || e.defaultPrevented) return;
  const text = e.clipboardData?.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  document.execCommand('insertText', false, text);
}

function onBeforeInput(e: InputEvent) {
  if (e.cancelable && e.dataTransfer) {
    const files = imageFiles(e.dataTransfer);
    if (files.length) {
      e.preventDefault();
      emit('files', files);
      return;
    }
  }
  if (e.inputType !== 'insertParagraph') return;
  e.preventDefault();
  document.execCommand('insertLineBreak');
}

function focus() {
  const node = el.value;
  if (!node) return;
  node.focus({ preventScroll: true });
  if (node instanceof HTMLTextAreaElement) node.setSelectionRange(node.value.length, node.value.length);
  else {
    const selection = getSelection();
    selection?.selectAllChildren(node);
    selection?.collapseToEnd();
  }
}
defineExpose({ el, focus });
</script>

<template>
  <div v-if="touch" ref="el" contenteditable="true" role="textbox" aria-multiline="true" autocapitalize="sentences"
       :data-placeholder="props.placeholder" :data-empty="model ? undefined : ''"
       @input="onInput" @beforeinput="onBeforeInput" @paste="onPaste" />
  <textarea v-else ref="el" v-model="model" :placeholder="props.placeholder" @paste="onPaste" />
</template>
