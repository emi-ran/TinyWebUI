<script setup lang="ts">
/**
 * Images and files, opened over the app rather than in a new tab. An image
 * shows full size; a PDF in the browser's own viewer, framed; Markdown
 * rendered; anything else as the text extracted from it (what the model
 * reads), with the original a Download away. Arrow keys step through the
 * other files it was opened with.
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../../core/api.ts';
import { downloadBytes } from '../../core/file_processing_logic.ts';
import { useViewer } from '../../stores/viewer.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import Markdown from '../Markdown.vue';

const viewer = useViewer();
const item = computed(() => viewer.current!);
const ext = computed(() => /\.[^.]+$/.exec(item.value.name.toLowerCase())?.[0] ?? '');

// A file named .pdf that has no PDF behind it (only its text was kept) is shown as that text.
const notPdf = ref(false);

/** How the current item is drawn. */
const mode = computed<'image' | 'pdf' | 'markdown' | 'text'>(() => {
  const it = item.value;
  if (it.kind === 'image') return 'image';
  if (it.kind === 'document' && ext.value === '.pdf' && !notPdf.value) return 'pdf';
  return ext.value === '.md' || ext.value === '.markdown' ? 'markdown' : 'text';
});
// Formats whose text is the file itself; for the rest (Word, Excel, ...) it is what was extracted from it.
const PLAIN = new Set(['', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.xml', '.yaml', '.yml', '.html', '.htm']);
const extracted = computed(() => item.value.kind === 'document' && mode.value === 'text' && !PLAIN.has(ext.value));

const original = computed(() => (item.value.kind === 'document' ? `/api/documents/${encodeURIComponent(item.value.id)}/original` : ''));
const download = computed(() => (item.value.kind === 'image' ? item.value.src : original.value));

// A document's text or PDF is fetched when it is the one shown, and only then.
const text = ref('');
const error = ref('');
const loading = ref(false);
let request = 0;

// A PDF is framed from the page's own memory: a download manager takes over a PDF the
// browser asks the server for, and the viewer then stays empty.
const pdfUrl = ref('');
let pdfLoad: AbortController | null = null;
function releasePdf() {
  pdfLoad?.abort();
  if (pdfUrl.value) URL.revokeObjectURL(pdfUrl.value);
  pdfUrl.value = '';
}
onBeforeUnmount(() => { request++; releasePdf(); });

/** The file's bytes as a PDF to frame, or null when they are not one. */
async function loadPdf(url: string, signal: AbortSignal): Promise<Blob | null> {
  const bytes = await downloadBytes(() => fetch(`${url}?raw=1`, { signal }), ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  // The type is set here, never taken from the file: only the PDF viewer ever opens it.
  return (await bytes.slice(0, 1024).text()).includes('%PDF-') ? new Blob([bytes], { type: 'application/pdf' }) : null;
}

watch(item, async (it) => {
  const mine = ++request;
  releasePdf();
  notPdf.value = false;
  error.value = '';
  loading.value = false;
  text.value = it.kind === 'text' ? it.text : '';
  if (it.kind !== 'document') return;
  loading.value = true;
  try {
    if (mode.value === 'pdf') {
      pdfLoad = new AbortController();
      const pdf = await loadPdf(original.value, pdfLoad.signal);
      if (mine !== request) return;
      if (pdf) { pdfUrl.value = URL.createObjectURL(pdf); return; }
      notPdf.value = true;
    }
    const doc = await api.get(`/api/documents/${encodeURIComponent(it.id)}`);
    if (mine === request) text.value = String(doc.content ?? '');
  } catch (err) {
    if (mine === request) error.value = `Couldn't open ${it.name}: ${err.message}`;
  } finally {
    if (mine === request) loading.value = false;
  }
}, { immediate: true });

function onKey(e: KeyboardEvent) {
  if (e.key === 'ArrowLeft') { e.preventDefault(); viewer.step(-1); }
  if (e.key === 'ArrowRight') { e.preventDefault(); viewer.step(1); }
}

// A click on empty space closes: the backdrop (the dialog itself is its target)
// or the room around a picture. It must also have been pressed there, so a text
// selection dragged out of the file does not close it.
let pressed: EventTarget | null = null;
function onPress(e: PointerEvent) {
  const el = e.target as Element;
  pressed = el.matches('dialog, .viewer-body.is-image') ? el : null;
}
function onClick(e: MouseEvent) {
  if (pressed && e.target === pressed) viewer.close();
  pressed = null;
}
</script>

<template>
  <Modal labelledby="viewerTitle" class="viewer" @close="viewer.close()" @pointerdown="onPress" @click="onClick">
    <div class="viewer-frame" tabindex="-1" @keydown="onKey">
      <header class="viewer-head">
        <Icon :name="item.kind === 'image' ? 'image' : 'doc'" />
        <h2 id="viewerTitle" :title="item.name">{{ item.name }}</h2>
        <span v-if="viewer.items.length > 1" class="viewer-count">{{ viewer.index + 1 }} of {{ viewer.items.length }}</span>
        <a v-if="download" class="btn viewer-download" :href="download" :download="item.name">Download</a>
        <button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)" @click="viewer.close()"><Icon name="x" /></button>
      </header>
      <div class="viewer-body" :class="`is-${mode}`">
        <img v-if="mode === 'image' && item.kind === 'image'" :class="{ 'is-figure': item.src.startsWith('data:image/svg+xml') }" :src="item.src" :alt="item.name">
        <p v-else-if="error" class="viewer-msg" role="alert">{{ error }}</p>
        <p v-else-if="loading" class="viewer-msg">Loading…</p>
        <iframe v-else-if="mode === 'pdf'" :src="pdfUrl" :title="item.name" />
        <template v-else>
          <p v-if="extracted" class="viewer-note">The text taken from this file, as the model reads it. Download it to see it as it was.</p>
          <div v-if="mode === 'markdown'" class="viewer-doc"><Markdown :text="text" /></div>
          <pre v-else class="viewer-text">{{ text }}</pre>
        </template>
      </div>
      <template v-if="viewer.items.length > 1">
        <button type="button" class="viewer-nav prev" aria-label="Previous file" title="Previous (←)" @click="viewer.step(-1)"><Icon name="chevronLeft" /></button>
        <button type="button" class="viewer-nav next" aria-label="Next file" title="Next (→)" @click="viewer.step(1)"><Icon name="chevronRight" /></button>
      </template>
    </div>
  </Modal>
</template>
