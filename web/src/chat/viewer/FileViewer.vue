<script setup lang="ts">
/**
 * Images and files, opened over the app rather than in a new tab. An image
 * shows full size; a PDF in the browser's own viewer, framed, with the text
 * read from it one switch away; Markdown rendered; anything else as the text
 * extracted from it (what the model reads), with the original a Download away.
 * Arrow keys step through the other files it was opened with.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { FilePagesReply, FilePageTextReply } from '../../../../shared/api.ts';
import { api } from '../../core/api.ts';
import { dataUrlBlob, downloadBytes, imageFileName } from '../../core/file_processing_logic.ts';
import { useViewer, type ViewItem } from '../../stores/viewer.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import Markdown from '../Markdown.vue';

const viewer = useViewer();
let lastItem: ViewItem = { kind: 'text', name: '', text: '' };
const item = computed(() => { if (viewer.current) lastItem = viewer.current; return lastItem; });
const displayName = ref('');
const ext = computed(() => /\.[^.]+$/.exec(item.value.name.toLowerCase())?.[0] ?? '');

// A file named .pdf that has no PDF behind it (only its text was kept) is shown as that text.
const notPdf = ref(false);

/** How the current item is drawn. */
const mode = computed<'image' | 'pdf' | 'markdown' | 'text'>(() => {
  const it = item.value;
  if (it.kind === 'image') return 'image';
  if ((it.kind === 'pdf' || (it.kind === 'document' && ext.value === '.pdf')) && !notPdf.value) return 'pdf';
  return ext.value === '.md' || ext.value === '.markdown' ? 'markdown' : 'text';
});
// Formats whose text is the file itself; for the rest (Word, Excel, ...) it is what was extracted from it.
const PLAIN = new Set(['', '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.log', '.xml', '.yaml', '.yml', '.html', '.htm']);
const extracted = computed(() => item.value.kind === 'document' && mode.value === 'text' && !PLAIN.has(ext.value));

const original = computed(() => item.value.kind === 'document' ? `/api/documents/${encodeURIComponent(item.value.id)}/original` : item.value.kind === 'pdf' || item.value.kind === 'file' ? `/api/files/${encodeURIComponent(item.value.id)}/content` : '');
const download = computed(() => (item.value.kind === 'image' ? item.value.src : original.value));

// A phone does nothing with a link to a large `data:` URL, so such a picture is saved from a blob.
function saveDataImage(e: MouseEvent) {
  const src = download.value;
  if (!src.startsWith('data:')) return;
  e.preventDefault();
  const blob = dataUrlBlob(src);
  const href = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href, download: imageFileName(displayName.value, blob.type) }).click();
  // Revoked a moment later: some browsers start the save after click() returns.
  setTimeout(() => URL.revokeObjectURL(href), 10000);
}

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

type Page = FilePageTextReply['pages'][number];
const pages = ref<Page[]>([]);
const textError = ref('');
const textLoading = ref(false);
const textView = ref(false);
const batch = ref(0);
const visiblePages = computed(() => pages.value.slice(batch.value * 25, (batch.value + 1) * 25));
const hasText = computed(() => pages.value.some(p => p.text.trim()) || !!text.value.trim());
watch([error, hasText], ([problem, available]) => { if (problem && available) textView.value = true; });
/** Whether the text read from a PDF is on screen instead of the PDF. */
const showText = computed(() => (mode.value === 'pdf' && textView.value) || (notPdf.value && item.value.kind === 'pdf'));
const textBody = ref<HTMLElement>();
async function goToPage() {
  if (!viewer.page) return;
  batch.value = Math.floor((viewer.page - 1) / 25);
  await nextTick();
  textBody.value?.querySelector<HTMLElement>(`[data-page="${viewer.page}"]`)?.scrollIntoView({ block: 'start' });
}
watch([() => viewer.page, pages, textView], () => { void goToPage(); }, { flush: 'post' });
// A new set of pages starts at its top, not where the last one was left.
watch(batch, () => { if (textBody.value) textBody.value.scrollTop = 0; });
const unread = (page: Page) => (page.status === 'failed' ? 'Could not be read' : 'Not read yet');
const copied = ref(false);
const copyError = ref('');
let copyTimer: ReturnType<typeof setTimeout> | undefined;
function resetCopy() { clearTimeout(copyTimer); copied.value = false; copyError.value = ''; }
onBeforeUnmount(() => clearTimeout(copyTimer));
async function copyText() {
  resetCopy();
  const all = pages.value.length ? pages.value.map(p => `Page ${p.page}\n${p.text || unread(p)}`).join('\n\n') : text.value;
  try {
    await navigator.clipboard.writeText(all);
    copied.value = true;
    copyTimer = setTimeout(() => { copied.value = false; }, 1400);
  } catch { copyError.value = 'Could not copy the text. Select it and copy it instead.'; }
}

watch(item, async (it) => {
  const mine = ++request;
  releasePdf();
  notPdf.value = false; textView.value = navigator.pdfViewerEnabled === false; batch.value = 0; displayName.value = it.name;
  error.value = ''; textError.value = ''; resetCopy();
  loading.value = false; textLoading.value = false; pages.value = [];
  text.value = it.kind === 'text' ? it.text : '';
  if (it.kind === 'file') {
    loading.value = true;
    try {
      const response = await fetch(`/api/files/${encodeURIComponent(it.id)}/content?raw=1`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = await response.text();
      if (mine === request) text.value = body;
    } catch (err) { if (mine === request) error.value = `Couldn't open ${it.name}: ${(err as Error).message}`; }
    finally { if (mine === request) loading.value = false; }
    return;
  }
  if (it.kind !== 'document' && it.kind !== 'pdf') return;
  const isPdf = it.kind === 'pdf' || ext.value === '.pdf';
  if (!isPdf) {
    loading.value = true;
    try { const doc = await api.get(`/api/documents/${encodeURIComponent(it.id)}`); if (mine === request) text.value = String(doc.content ?? ''); }
    catch (err) { if (mine === request) error.value = `Couldn't open ${it.name}: ${(err as Error).message}`; }
    finally { if (mine === request) loading.value = false; }
    return;
  }
  loading.value = true; textLoading.value = true;
  const url = original.value;
  pdfLoad = new AbortController();
  const signal = pdfLoad.signal;
  void (async () => {
    try {
      const pdf = await loadPdf(url, signal);
      if (mine !== request) return;
      if (pdf) pdfUrl.value = URL.createObjectURL(pdf);
      else notPdf.value = true;
    } catch (err) { if (mine === request) error.value = `Couldn't open ${it.name}: ${(err as Error).message}`; }
    finally { if (mine === request) loading.value = false; }
  })();
  try {
    let fileId = it.kind === 'pdf' ? it.id : null;
    if (it.kind === 'document') {
      const doc = await api.get(`/api/documents/${encodeURIComponent(it.id)}`);
      if (mine !== request) return;
      displayName.value = String(doc.filename ?? it.name);
      fileId = doc.fileId; text.value = String(doc.content ?? '');
    }
    if (fileId) {
      const base = `/api/files/${encodeURIComponent(fileId)}/pages`;
      const info = await api.get<FilePagesReply>(base);
      if (mine !== request) return;
      if (it.kind === 'pdf') displayName.value = info.file.name;
      if (info.pages.some(p => p.hasText)) {
        const count = Math.max(info.file.pageCount ?? 0, ...info.pages.map(p => p.page));
        const all: Page[] = [];
        for (let n = 1; n <= Math.ceil(count / 25); n++) {
          const result = await api.get<FilePageTextReply>(`${base}/text/${n}`);
          if (mine !== request) return;
          all.push(...result.pages);
        }
        const byPage = new Map(all.map(p => [p.page, p]));
        pages.value = Array.from({ length: count }, (_, i) => byPage.get(i + 1) ?? { page: i + 1, text: '', status: 'pending' });
      }
    }
  } catch (err) { if (mine === request) textError.value = `Couldn't load text: ${(err as Error).message}`; }
  finally { if (mine === request) textLoading.value = false; }
}, { immediate: true });

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && viewer.docked) { e.preventDefault(); e.stopPropagation(); viewer.close(); return; }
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
  <component :is="viewer.docked ? 'aside' : Modal" labelledby="viewerTitle" :aria-labelledby="viewer.docked ? 'viewerTitle' : undefined" :class="viewer.docked ? 'source-pane' : 'viewer'" @close="viewer.close()" @pointerdown="onPress" @click="onClick" @keydown.esc.stop="viewer.close()">
    <div class="viewer-frame" tabindex="-1" @keydown="onKey">
      <header class="viewer-head">
        <Icon :name="item.kind === 'image' ? 'image' : 'doc'" />
        <h2 id="viewerTitle" :title="displayName">{{ displayName }}</h2>
        <span v-if="viewer.page" class="viewer-count">Page {{ viewer.page }}</span>
        <button v-if="viewer.docked" type="button" class="icon-btn" title="Open full viewer" aria-label="Open full viewer" @click="viewer.docked = false"><Icon name="arrowRight" /></button>
        <div v-if="mode === 'pdf' && !textLoading && (hasText || textError)" class="viewer-switch" role="group" aria-label="Show as"><button type="button" :aria-pressed="!textView" @click="textView = false">PDF</button><button type="button" :aria-pressed="textView" @click="textView = true">Text</button></div>
        <span v-if="viewer.items.length > 1" class="viewer-count">{{ viewer.index + 1 }} of {{ viewer.items.length }}</span>
        <button v-if="showText && hasText" type="button" class="viewer-copy" :title="copied ? 'Copied' : 'Copy all the text'" @click="copyText"><Icon :name="copied ? 'check' : 'copy'" /><span aria-live="polite">{{ copied ? 'Copied' : 'Copy' }}</span></button>
        <a v-if="download" class="btn viewer-download" :href="download" :download="displayName" @click="saveDataImage">Download</a>
        <button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)" @click="viewer.close()"><Icon name="x" /></button>
      </header>
      <div v-if="showText" ref="textBody" class="viewer-body">
        <p v-if="textError" class="viewer-msg" role="alert">{{ textError }}</p>
        <div v-else class="pdf-text-column">
          <p v-if="copyError" class="pdf-copy-error" role="alert">{{ copyError }}</p>
          <template v-if="pages.length">
            <section v-for="page in visiblePages" :key="page.page" class="pdf-page" :data-page="page.page" :class="{ unread: !page.text, 'source-page': page.page === viewer.page }">
              <h3>Page {{ page.page }}</h3>
              <p>{{ page.text || unread(page) }}</p>
            </section>
            <div v-if="pages.length > 25" class="pdf-text-nav">
              <button type="button" :disabled="batch === 0" @click="batch--">Previous pages</button>
              <span>{{ batch * 25 + 1 }}–{{ Math.min((batch + 1) * 25, pages.length) }} of {{ pages.length }}</span>
              <button type="button" :disabled="(batch + 1) * 25 >= pages.length" @click="batch++">Next pages</button>
            </div>
          </template>
          <!-- Only the extracted text was kept: it has no pages to head. -->
          <section v-else class="pdf-page"><p>{{ text }}</p></section>
        </div>
      </div>
      <!-- Hidden, not removed, behind the text: the PDF keeps its place. -->
      <div v-show="!showText" class="viewer-body" :class="`is-${mode}`">
        <img v-if="mode === 'image' && item.kind === 'image'" :class="{ 'is-figure': item.src.startsWith('data:image/svg+xml') }" :src="item.src" :alt="item.name">
        <p v-else-if="error || (notPdf && textError)" class="viewer-msg" role="alert">{{ error || textError }}</p>
        <p v-else-if="loading || (notPdf && textLoading)" class="viewer-msg">Loading…</p>
        <iframe v-else-if="mode === 'pdf'" :key="viewer.page" :src="viewer.page ? `${pdfUrl}#page=${viewer.page}&navpanes=0&view=FitH` : pdfUrl" :title="displayName" />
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
  </component>
</template>

<style scoped>
/* The header answers to the dialog's width: on a phone the switch takes a row of its own. */
.viewer-frame { container-type: inline-size; }
.viewer-head { flex-wrap: wrap; }
.viewer-head h2 { min-width: 4rem; }
.viewer-switch {
  display: flex; flex: none; gap: 2px; padding: 2px;
  border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--bg);
}
.viewer-switch button {
  min-width: 4rem; min-height: calc(var(--tap) - 6px); padding: 0 .75rem; border: 0; border-radius: calc(var(--r-sm) - 2px);
  background: transparent; color: var(--muted); font-size: var(--fs-small);
}
.viewer-switch button:hover { color: var(--fg); }
.viewer-switch button[aria-pressed="true"] { background: color-mix(in srgb, var(--fg) 12%, var(--bg)); color: var(--fg); font-weight: 600; }
.viewer-switch button:focus-visible { outline: 2px solid var(--focus, var(--accent)); outline-offset: -2px; }
.viewer-copy { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: .375rem; min-width: 6rem; background: transparent; font-size: var(--fs-small); }
.viewer-copy .ic { width: 1rem; height: 1rem; }
.pdf-text-column { display: flex; flex-direction: column; gap: 1rem; width: min(48rem, 100%); margin: 0 auto; padding: 1.5rem 1rem 2.5rem; animation: viewer-text-in .15s ease; }
@keyframes viewer-text-in { from { opacity: 0; } to { opacity: 1; } }
.pdf-page { padding: 1.25rem 2rem 1.75rem; border: 1px solid var(--line); border-radius: var(--r-md); background: var(--raise); }
.pdf-page h3 { margin: 0 0 1rem; padding-bottom: .625rem; border-bottom: 1px solid var(--line); color: var(--muted); font-size: var(--fs-meta); font-weight: 600; font-variant-numeric: tabular-nums; }
.pdf-page p { margin: 0; font-size: var(--fs-ui); line-height: 1.7; white-space: pre-wrap; overflow-wrap: anywhere; }
.pdf-page.unread { padding-bottom: 1.25rem; border-style: dashed; background: transparent; }
.pdf-page.unread p { color: var(--muted); }
.pdf-copy-error { margin: 0; color: var(--err); font-size: var(--fs-meta); }
.pdf-text-nav { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; color: var(--muted); font-size: var(--fs-meta); font-variant-numeric: tabular-nums; }
@container (max-width: 480px) {
  .viewer-switch { order: 1; flex: 0 0 100%; }
  .viewer-switch button { flex: 1; }
  .viewer-copy { min-width: var(--tap); padding: 0 .5rem; }
  .viewer-copy span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  /* Room at the end for the previous and next file buttons, which sit at the bottom here. */
  .pdf-text-column { padding: .75rem .625rem 4.5rem; }
  .pdf-page { padding: 1rem 1rem 1.25rem; }
}
@media (prefers-reduced-motion: reduce) { .pdf-text-column { animation: none; } }
</style>
