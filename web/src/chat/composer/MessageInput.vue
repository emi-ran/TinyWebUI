<script setup lang="ts">
/**
 * The text field of a message box. A phone keyboard (Gboard) only hands an
 * image to an editable element, never to a textarea, so touch devices get a
 * contenteditable that keeps plain text and passes images on as files.
 */
import { nextTick, onMounted, ref, watch } from 'vue';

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
watch(model, () => nextTick(write));
onMounted(write);

function fileFrom(src: string): File | null {
  const m = /^data:(image\/[\w.+-]+);base64,(.*)$/s.exec(src);
  if (!m) return null;
  const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
  return new File([bytes], `pasted-${Date.now()}.${m[1].slice(6).replace('jpeg', 'jpg')}`, { type: m[1] });
}

function onInput() {
  // What the keyboard inserted as a picture becomes an attachment.
  const files: File[] = [];
  for (const img of el.value!.querySelectorAll('img')) {
    const file = fileFrom(img.src);
    if (file) files.push(file);
    img.remove();
  }
  if (files.length) emit('files', files);
  const text = read();
  if (!text) el.value!.textContent = '';
  model.value = text;
}

function onPaste(e: ClipboardEvent) {
  emit('paste', e);
  if (!touch || e.defaultPrevented) return;
  const text = e.clipboardData?.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  document.execCommand('insertText', false, text);
}

function onBeforeInput(e: InputEvent) {
  if (e.inputType !== 'insertParagraph') return;
  e.preventDefault();
  document.execCommand('insertLineBreak');
}

function focus() {
  const node = el.value;
  if (!node) return;
  node.focus();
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
