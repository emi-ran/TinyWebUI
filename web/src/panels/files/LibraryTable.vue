<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { FileInfo, FileLimitsReply, FileReply, FilesReply, ReadEstimateReply } from '../../../../shared/api.ts';
import { api } from '../../core/api.ts';
import { useChat } from '../../stores/chat.ts';
import { usePanels, PANEL } from '../../stores/panels.ts';
import { useViewer } from '../../stores/viewer.ts';
import { useSession } from '../../stores/session.ts';
import { useFileProcessing } from '../../stores/file_processing.ts';
import { imageName, processImageWithFallback, uploadOriginal } from '../../core/image_processing.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import Popover from '../../ui/Popover.vue';

const props = defineProps<{ projectId?: string | null, projectName?: string, active: boolean }>();
type Upload = { key: number, name: string, percent: number, error: string };
const files = ref<FileInfo[] | null>(null);
const uploads = ref<Upload[]>([]);
const limits = ref<FileLimitsReply>();
const error = ref('');
const query = ref('');
const kind = ref('all');
const dragging = ref(false);
const kindLabel = (value: string) => value === 'pdf' ? 'PDF' : value.charAt(0).toUpperCase() + value.slice(1);
const estimates = ref<Record<string, ReadEstimateReply>>({});
const estimateErrors = ref<Record<string, string>>({});
const estimating = new Set<string>();
const menu = ref<string | null>(null);
const deleting = ref<FileInfo>();
const deletingBusy = ref(false);
const deleteError = ref('');
const input = ref<HTMLInputElement>();
const results = ref<HTMLElement>();
let heightFrame = 0;
// The results clip only while their height is being animated. A box that always
// clipped squeezed a row's menu into the table: one file left it no room.
const resizing = ref(false);
function beforeFilterLeave() { cancelAnimationFrame(heightFrame); resizing.value = true; if (results.value) results.value.style.height = `${results.value.getBoundingClientRect().height}px`; }
function enterFilter(el: Element) { const box = results.value; if (box) heightFrame = requestAnimationFrame(() => { box.style.height = `${(el as HTMLElement).getBoundingClientRect().height}px`; }); }
function afterFilterEnter() { cancelAnimationFrame(heightFrame); resizing.value = false; if (results.value) results.value.style.height = ''; }
const chat = useChat();
const panels = usePanels();
const viewer = useViewer();
const session = useSession();
const processing = useFileProcessing();
let timer: ReturnType<typeof setTimeout> | undefined;
let sequence = 0;
let uploadSequence = 0;
const shown = computed(() => (files.value || []).filter(f => (kind.value === 'all' || f.kind === kind.value) && f.name.toLowerCase().includes(query.value.trim().toLowerCase())));
const kinds = computed(() => [...new Set((files.value || []).map(f => f.kind))]);
const url = (f: FileInfo) => `/api/files/${encodeURIComponent(f.id)}`;
async function estimate(f: FileInfo) {
  if (estimating.has(f.id)) return;
  estimating.add(f.id);
  delete estimateErrors.value[f.id];
  try { estimates.value[f.id] = await api.get<ReadEstimateReply>(`${url(f)}/read-estimate`); }
  catch (e) { estimateErrors.value[f.id] = (e as Error).message || 'Could not load the estimate.'; }
  finally { estimating.delete(f.id); }
}
const size = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
async function load() {
  clearTimeout(timer);
  const request = ++sequence;
  if (!props.active || document.hidden) return;
  try {
    const suffix = props.projectId ? `?projectId=${encodeURIComponent(props.projectId)}` : '';
    const [result, lim] = await Promise.all([api.get<FilesReply>(`/api/files${suffix}`), api.get<FileLimitsReply>('/api/files/limits')]);
    if (request !== sequence) return;
    files.value = result.files; limits.value = lim; error.value = '';
    for (const f of result.files) {
      if (f.kind === 'pdf' && f.pageCount === null && !processing.jobs[f.id]) {
        void processing.start(f.id, lim.pdfMaxPages).then(() => { if (!processing.jobs[f.id] && props.active) void load(); });
      }
    }
    for (const f of result.files.filter(f => f.status === 'awaiting_choice' && !estimates.value[f.id])) {
      if (!estimateErrors.value[f.id]) void estimate(f);
    }
  } catch (e) { if (request === sequence) error.value = (e as Error).message; }
  if (request === sequence && props.active && !document.hidden && files.value?.some(f => f.status === 'processing')) timer = setTimeout(load, 3000);
}
watch(() => [props.active, props.projectId], () => { if (!props.active) menu.value = null; files.value = null; void load(); }, { immediate: true });
function visibility() { if (!document.hidden) void load(); else { sequence++; clearTimeout(timer); } }
function outside(e: PointerEvent) { if (menu.value && !(e.target as Element).closest?.('.library-actions') && !document.querySelector('.library-menu')?.contains(e.target as Node)) menu.value = null; }
onMounted(() => { document.addEventListener('visibilitychange', visibility); document.addEventListener('pointerdown', outside); });
onBeforeUnmount(() => { sequence++; clearTimeout(timer); cancelAnimationFrame(heightFrame); document.removeEventListener('visibilitychange', visibility); document.removeEventListener('pointerdown', outside); });
async function upload(file: File) {
  const item: Upload = { key: ++uploadSequence, name: file.name, percent: 0, error: '' };
  uploads.value.push(item);
  const row = uploads.value[uploads.value.length - 1];
  try { if (!limits.value) limits.value = await api.get<FileLimitsReply>('/api/files/limits'); }
  catch (e) { row.error = (e as Error).message; return; }
  if (file.size > limits.value.fileMaxBytes) { row.error = 'File exceeds the maximum size.'; return; }
  let body: Blob = file;
  const image = file.type.startsWith('image/') || (!file.type && /\.(heic|heif|avif|jpe?g|png|webp|gif|svg)$/i.test(file.name));
  try { if (image) body = await processImageWithFallback(file); } catch (e) { row.error = e instanceof Error ? e.message : 'Could not process image.'; return; }
  const params = new URLSearchParams({ name: image ? imageName(file.name, body.type) : file.name });
  if (props.projectId) params.set('projectId', props.projectId);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/files?${params}`); xhr.setRequestHeader('content-type', body.type || 'application/octet-stream');
  xhr.upload.onprogress = e => { if (e.lengthComputable) row.percent = Math.round(e.loaded / e.total * 100); };
  xhr.onerror = () => { row.error = 'Upload failed.'; };
  xhr.onload = async () => {
    if (xhr.status < 200 || xhr.status >= 300) { try { row.error = JSON.parse(xhr.responseText).error || 'Upload failed.'; } catch { row.error = 'Upload failed.'; } }
    else {
      const result = JSON.parse(xhr.responseText) as FileReply;
      if (image && limits.value?.keepOriginalImages) {
        try { await uploadOriginal(result.file.id, file); }
        catch (e) { row.error = `Could not save original: ${e instanceof Error ? e.message : 'Upload failed.'}`; void load(); return; }
      }
      uploads.value = uploads.value.filter(u => u.key !== row.key);
      if (result.file.kind === 'pdf' && result.file.pageCount === null && limits.value) {
        void processing.start(result.file.id, limits.value.pdfMaxPages, file).then(() => { if (props.active) void load(); });
      }
      void load();
    }
  };
  xhr.send(body);
}
function picked(e: Event) { const el = e.target as HTMLInputElement; for (const f of Array.from(el.files || [])) upload(f); el.value = ''; }
function dropped(e: DragEvent) { for (const f of Array.from(e.dataTransfer?.files || [])) upload(f); }
async function remove() { if (!deleting.value) return; deletingBusy.value = true; deleteError.value = ''; try { await api.del(url(deleting.value)); processing.stop(deleting.value.id); deleting.value = undefined; await load(); } catch (e) { deleteError.value = (e as Error).message; } finally { deletingBusy.value = false; } }
function use(f: FileInfo) { menu.value = null; if (!panels.closeAll()) return; chat.newChat({ folder: props.projectName || null }); chat.draft = [`Please use ${f.name} (file ID: ${f.id}).`, chat.draft.trim()].filter(Boolean).join('\n\n'); chat.focusTick++; }
async function download(f: FileInfo) { menu.value = null; try { await api.download(`${url(f)}/content?raw=1`, f.name); } catch (e) { error.value = (e as Error).message; } }
async function read(f: FileInfo, mode: 'all' | 'on_demand' | 'paused') { try { await api.post(`${url(f)}/read`, { mode }); await load(); } catch (e) { error.value = (e as Error).message; } }
function status(f: FileInfo) { const job = processing.jobs[f.id]; if (job) return job.error ? `Failed: ${job.error}` : `Reading ${job.done} of ${job.total || '?'}`; return ({ stored: 'Stored, not read', processing: `Reading ${f.pagesRead} of ${f.pageCount ?? '?'}`, awaiting_choice: 'Needs your choice', ready: 'Ready', partial: 'Partly read', failed: 'Failed' })[f.status]; }
function statusIcon(f: FileInfo) { const job = processing.jobs[f.id]; if (job) return job.error ? 'x' : 'doing'; return f.status === 'ready' ? 'check' : f.status === 'failed' ? 'x' : f.status === 'processing' ? 'doing' : 'todo'; }
</script>

<template>
  <div class="library" :class="{ dragging }" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="dragging = false; dropped($event)">
    <div class="page-toolbar library-toolbar"><input v-model="query" type="search" placeholder="Search by name" aria-label="Search files"><div v-if="kinds.length" class="library-filters"><button type="button" :aria-pressed="kind === 'all'" @click="kind = 'all'">All</button><button v-for="k in kinds" :key="k" type="button" :aria-pressed="kind === k" @click="kind = k">{{ kindLabel(k) }}</button></div><button type="button" class="primary" @click="input?.click()">Upload</button><input ref="input" class="visually-hidden" type="file" multiple tabindex="-1" @change="picked"></div>
    <p v-if="limits" class="muted library-usage">{{ size(limits.usedBytes) }} used<span v-if="limits.quotaBytes"> of {{ size(limits.quotaBytes) }}</span>.</p><p v-if="error" role="alert">{{ error }}</p>
    <TransitionGroup name="library-row" tag="div"><div v-for="u in uploads" :key="u.key" class="library-upload-row"><span>{{ u.name }}</span><span v-if="u.error" role="alert"><Icon name="x" /> Failed: {{ u.error }} <button type="button" class="link" @click="uploads = uploads.filter(x => x.key !== u.key)">Dismiss</button></span><span v-else role="status"><Icon name="doing" /> Uploading {{ u.percent }}%</span></div></TransitionGroup>
    <div ref="results" class="library-results" :class="{ resizing }"><Transition name="library-filter" mode="out-in" @before-leave="beforeFilterLeave" @enter="enterFilter" @after-enter="afterFilterEnter"><div :key="`${kind}:${query}`"><p v-if="files === null" class="empty">Loading…</p><p v-else-if="!shown.length" class="empty">{{ files.length ? 'No file matches.' : 'No files yet.' }}</p>
    <table v-else class="data-table library-table"><thead><tr><th>Name</th><th class="library-detail">Type</th><th class="library-detail">Size</th><th class="library-detail">Stored</th><th class="library-status-col">Status</th><th class="library-detail">Added</th><th><span class="visually-hidden">Actions</span></th></tr></thead><tbody>
      <template v-for="f in shown" :key="f.id"><tr :class="{ 'library-has-extra': f.error || f.status === 'awaiting_choice' || f.status === 'processing' || (f.status === 'failed' && f.pageCount) }"><td><button v-if="f.kind === 'image'" type="button" class="link library-name" @click="viewer.show([{ kind: 'image', name: f.name, src: `${url(f)}/content` }])">{{ f.name }}</button><span v-else class="library-name">{{ f.name }}</span><small class="library-mobile-meta">{{ kindLabel(f.kind) }} · {{ size(f.size) }} · {{ f.storage === 'r2' ? 'R2' : 'Local' }} · {{ new Date(f.createdAt).toLocaleDateString() }}</small><span class="library-mobile-status" :data-status="f.status"><Icon :name="statusIcon(f)" /> {{ status(f) }}</span></td><td class="library-detail">{{ kindLabel(f.kind) }}</td><td class="library-detail">{{ size(f.size) }}</td><td class="library-detail">{{ f.storage === 'r2' ? 'R2' : 'Local' }}</td><td class="library-status-col" :data-status="f.status"><Icon :name="statusIcon(f)" /> {{ status(f) }}<div v-if="f.status === 'processing' && f.pageCount" class="library-progress"><span :style="{ width: `${Math.min(100, f.pagesRead / f.pageCount * 100)}%` }" /></div></td><td class="library-detail">{{ new Date(f.createdAt).toLocaleDateString() }}</td><td><div class="library-actions"><button type="button" class="icon-btn" :aria-label="`Actions for ${f.name}`" :aria-expanded="menu === f.id" @click="menu = menu === f.id ? null : f.id"><Icon name="more" /></button><Popover v-if="menu === f.id" class="library-menu" side="right" :aria-label="`Actions for ${f.name}`"><button type="button" class="pop-item" @click="use(f)">Use in chat</button><button type="button" class="pop-item" @click="download(f)">Download</button><button type="button" class="pop-item pop-danger" @click="menu = null; deleteError = ''; deleting = f">Delete</button></Popover></div></td></tr>
      <tr v-if="f.error || f.status === 'awaiting_choice' || f.status === 'processing' || (f.status === 'failed' && f.pageCount)" class="library-extra"><td colspan="7"><span v-if="f.error" class="library-error">{{ f.error }}</span><div v-if="f.status === 'processing' && f.pageCount" class="library-progress library-mobile-status"><span :style="{ width: `${Math.min(100, f.pagesRead / f.pageCount * 100)}%` }" /></div><button v-if="f.status === 'processing'" type="button" @click="read(f, 'paused')">Pause</button><button v-if="f.status === 'failed' && f.pageCount" type="button" @click="read(f, 'all')">Retry</button><div v-if="f.status === 'awaiting_choice'" class="library-choice"><strong>Needs your choice</strong><p v-if="limits && !limits.canAutoRead">No document model is configured. <button v-if="session.me.isAdmin" type="button" class="link" @click="panels.openPanel(PANEL.DOCUMENTS)">Open document settings</button></p><template v-else-if="limits"><p v-if="estimates[f.id]">Read all: {{ estimates[f.id].pages }} pages, about {{ estimates[f.id].estimatedInputTokens.toLocaleString() }} input and {{ estimates[f.id].estimatedOutputTokens.toLocaleString() }} output tokens.</p><p v-else-if="estimateErrors[f.id]" role="alert">Estimate unavailable: {{ estimateErrors[f.id] }} <button type="button" class="link" @click="estimate(f)">Retry estimate</button></p><p v-else>Loading estimate...</p><button type="button" class="primary" @click="read(f, 'on_demand')">Read as needed</button> <button type="button" :disabled="!estimates[f.id]" @click="read(f, 'all')">Read all</button></template></div></td></tr></template>
    </tbody></table></div></Transition></div>
    <Transition name="library-dialog"><Modal v-if="deleting" labelledby="deleteFileTitle" title="Delete file?" icon="trash" danger @close="!deletingBusy && (deleting = undefined)"><div class="modal-body"><p>Delete “{{ deleting.name }}”?</p><p v-if="deleteError" role="alert">{{ deleteError }}</p><div class="dialog-actions"><button type="button" :disabled="deletingBusy" @click="deleting = undefined">Cancel</button><button type="button" class="primary danger-solid" :disabled="deletingBusy" @click="remove">Delete file</button></div></div></Modal></Transition>
  </div>
</template>
<style scoped>
.library { min-width: 0; }
.library-filters { display: flex; flex-wrap: wrap; gap: .4rem; }
.library-filters [aria-pressed="true"] { background: var(--fg); color: var(--bg); }
.library.dragging { outline: 2px dashed var(--fg); outline-offset: 4px; }
.library-toolbar { flex-wrap: nowrap; } .library-toolbar > input[type="search"] { flex: 1 1 8rem; min-width: 0; } .library-toolbar > .primary { flex: none; }
.library-usage { font-size: var(--fs-meta); }
.library-choice { margin: .25rem 0 .5rem 1rem; padding: .75rem; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--panel); }
.library-results { transition: height var(--t-fast) var(--ease); } .library-results.resizing { overflow: clip; }
.library-table { width: 100%; table-layout: fixed; }
.library-table th:first-child { width: 23%; } .library-table th:last-child { width: 3rem; }
.library-table td { overflow-wrap: anywhere; vertical-align: middle; }
.library-table .library-status-col { width: 10rem; white-space: nowrap; overflow-wrap: normal; }
.library-has-extra td { border-bottom: 0; }
.library-extra td { padding-top: 0; }
.library-error { color: var(--err); margin-right: .5rem; }
.library-name { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
button.library-name { padding: 0; border: 0; background: none; text-align: left; }
.library-actions { position: relative; }
.library-mobile-meta, .library-mobile-status { display: none; }
.library-status-col .ic, .library-mobile-status .ic { display: inline-block; width: 1rem; height: 1rem; vertical-align: middle; }
[data-status="ready"] .ic { color: var(--ok); } [data-status="failed"] .ic { color: var(--err); }
.library-progress { height: 3px; background: var(--line); } .library-progress span { display: block; height: 100%; background: var(--fg); transition: width var(--t-med) var(--ease); }
.library-extra p { margin: .35rem 0; }
.library-upload-row .ic { display: inline-block; width: 1rem; height: 1rem; vertical-align: middle; }
.library-upload-row { display: flex; justify-content: space-between; gap: 1rem; max-height: 12rem; padding: .6rem 0; overflow: hidden; overflow-wrap: anywhere; }
.library-filter-enter-active, .library-filter-leave-active, .library-dialog-enter-active, .library-dialog-leave-active { transition: opacity var(--t-fast) var(--ease); }
.library-filter-enter-from, .library-filter-leave-to, .library-dialog-enter-from, .library-dialog-leave-to { opacity: 0; }
.library-row-enter-active { transition: all var(--t-med) var(--ease); } .library-row-leave-active { transition: all var(--t-fast) var(--ease); } .library-row-enter-from, .library-row-leave-to { opacity: 0; max-height: 0; padding-top: 0; padding-bottom: 0; transform: translateY(6px); }
@container (max-width: 700px) {
  .library-toolbar { flex-wrap: wrap; }
  .library-toolbar > input[type="search"] { flex: 1 1 0; }
  .library-filters { order: 2; flex: 0 0 100%; }
  .library-upload-row { flex-direction: column; gap: .25rem; }
  .library-table, .library-table tbody { display: block; }
  .library-table tr { display: flex; align-items: center; border-bottom: 1px solid var(--line); }
  .library-table tr.library-has-extra { border-bottom: 0; }
  .library-table tr:last-child { border-bottom: 0; }
  .library-table td { border-bottom: 0; }
  .library-table thead, .library-detail, .library-status-col { display: none; }
  .library-table td:first-child { flex: 1; min-width: 0; }
  .library-table td:last-child { flex: 0 0 3rem; }
  .library-table .library-extra td { flex: 1; }
  .library-mobile-meta, .library-mobile-status { display: block; color: var(--muted); font-size: var(--fs-meta); }
}
@media (prefers-reduced-motion: reduce) { .library-results, .library-row-enter-active, .library-row-leave-active, .library-progress span, .library-filter-enter-active, .library-filter-leave-active, .library-dialog-enter-active, .library-dialog-leave-active { transition: none; } }
</style>
