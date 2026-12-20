<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { FileInfo, FileLimitsReply, FileReply, FilesReply, FileVersionInfo, FileVersionRestoreReply, FileVersionsReply, ReadEstimateReply, RenameDocumentReply } from '../../../../shared/api.ts';
import { fileExtension, fileKind as attachmentKind, versionableText, type FileKind } from '../../../../shared/files.ts';
import { api } from '../../core/api.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { fileKind as iconKind } from '../../core/file_kind.ts';
import { useChat } from '../../stores/chat.ts';
import { usePanels, PANEL } from '../../stores/panels.ts';
import { useViewer } from '../../stores/viewer.ts';
import { useSession } from '../../stores/session.ts';
import { useFileProcessing } from '../../stores/file_processing.ts';
import { imageName, processImageWithFallback, uploadOriginal } from '../../core/image_processing.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import Popover from '../../ui/Popover.vue';
import type { ChatAttachment } from './attachment.ts';

/**
 * One list of what the person has attached: library files and the documents and
 * images attached in chats. A library file and the chat attachment that is the
 * same file are one row, so nothing is listed twice.
 * `chatOnly` (the Space page's view when documents are off) lists attachments
 * alone and never reads the library; a project lists its own files only.
 */
const props = defineProps<{ projectId?: string | null, projectName?: string, active: boolean, chatOnly?: boolean, attachments?: ChatAttachment[] | null }>();
const emit = defineEmits<{ goToChat: [chatId: string] }>();
type Upload = { key: number, name: string, percent: number, error: string };
// One row of the list: a library file, a chat attachment, or both.
type Row = { key: string, name: string, kind: FileKind, file?: FileInfo, att?: ChatAttachment, createdAt: number | null, open?: () => void };
const files = ref<FileInfo[] | null>(null);
const uploads = ref<Upload[]>([]);
const limits = ref<FileLimitsReply>();
const error = ref('');
const query = ref('');
const kind = ref<'all' | FileKind>('all');
const KIND_LABELS: Record<FileKind, string> = { pdf: 'PDF', image: t('Image'), text: t('Text'), audio: t('Audio'), document: t('Document'), other: t('Other') };
const kindLabel = (value: FileKind) => KIND_LABELS[value] ?? value;
const estimates = ref<Record<string, ReadEstimateReply>>({});
const estimateErrors = ref<Record<string, string>>({});
const estimating = new Set<string>();
const menu = ref<string | null>(null);
const deleting = ref<FileInfo>();
const deletingAttached = ref(false);
const deletingBusy = ref(false);
const deleteError = ref('');
const renaming = ref<Row>();
const renameName = ref('');
const renameError = ref('');
const renameBusy = ref(false);
const renameInput = ref<HTMLInputElement>();
let renameFocusKey = '';
const renameSuffix = computed(() => fileExtension(renaming.value?.name ?? ''));
const renameValid = computed(() => !!renameName.value.trim() && renameName.value.trim() !== renaming.value?.name.slice(0, renaming.value.name.length - renameSuffix.value.length));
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
const url = (f: FileInfo) => `/api/files/${encodeURIComponent(f.id)}`;
async function estimate(f: FileInfo) {
  if (estimating.has(f.id)) return;
  estimating.add(f.id);
  delete estimateErrors.value[f.id];
  try { estimates.value[f.id] = await api.get<ReadEstimateReply>(`${url(f)}/read-estimate`); }
  catch (e) { estimateErrors.value[f.id] = (e as Error).message || t('Could not load the estimate.'); }
  finally { estimating.delete(f.id); }
}
const size = (n: number) => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const when = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

// Pairing: a chat attachment whose library copy is in the list is that file's row.
// Documents pair only by their stored file id. Images have no stored file id,
// so they use chat and name. Each file takes at most one attachment.
const rows = computed<Row[] | null>(() => {
  if (files.value === null || props.attachments === null) return null;
  const list = files.value;
  const atts = props.attachments ?? [];
  const attOf = new Map<string, ChatAttachment>();
  const usedFiles = new Set<string>();
  const usedAtts = new Set<ChatAttachment>();
  const pair = (a: ChatAttachment, f: FileInfo) => { attOf.set(f.id, a); usedFiles.add(f.id); usedAtts.add(a); };
  for (const a of atts) {
    const f = a.fileId ? list.find(x => x.id === a.fileId && !usedFiles.has(x.id)) : undefined;
    if (f) pair(a, f);
  }
  for (const a of atts) {
    if (usedAtts.has(a) || a.documentId || a.fileId) continue;
    const f = list.find(x => !usedFiles.has(x.id) && x.chatId === a.chatId && x.name === a.matchName);
    if (f) pair(a, f);
  }
  const out: Row[] = list.map((f): Row => {
    const att = attOf.get(f.id);
    return {
      key: `f:${f.id}`, name: f.name, kind: f.kind, file: f, att, createdAt: f.createdAt,
      open: att ? att.open : f.kind === 'pdf' ? () => viewer.show([{ kind: 'pdf', name: f.name, id: f.id }]) : f.kind === 'image' ? () => viewer.show([{ kind: 'image', name: f.name, src: `${url(f)}/content` }]) : f.kind === 'text' ? () => viewer.show([{ kind: 'file', name: f.name, id: f.id }]) : undefined
    };
  });
  for (const a of atts) {
    if (usedAtts.has(a)) continue;
    out.push({
      key: a.key, name: a.name, kind: attachmentKind(a.mime || '', a.matchName === 'image' ? 'image.png' : a.matchName),
      att: a, createdAt: a.createdAt, open: a.open
    });
  }
  // Newest first; a row without a date goes last.
  return out.sort((x, y) => (y.createdAt ?? 0) - (x.createdAt ?? 0));
});
const kinds = computed(() => [...new Set((rows.value || []).map(r => r.kind))]);
// A kind that no row has any more (its last file was deleted, say) cannot stay selected.
watch(kinds, (list) => { if (kind.value !== 'all' && !list.includes(kind.value)) kind.value = 'all'; });
const q = computed(() => query.value.trim().toLowerCase());
const shown = computed(() => (rows.value || []).filter(r => (kind.value === 'all' || r.kind === kind.value)
  && (!q.value || r.name.toLowerCase().includes(q.value) || (r.att?.chatTitle || '').toLowerCase().includes(q.value))));
// The icon is the file's own kind: the library's type when there is a file, else the attachment's.
const iconName = (r: Row) => iconKind(r.name, r.file ? r.file.mime : r.att?.mime).icon;
// A phone shows the other columns as one muted line under the name, only the parts it has.
const mobileMeta = (r: Row) => [r.file ? size(r.file.size) : '', r.createdAt ? when(r.createdAt) : '', r.att?.chatTitle ?? ''].filter(Boolean).join(' · ');
// A project has no chat attachments, so it has no Chat column.
const showChat = computed(() => props.attachments !== undefined);
// Only the reading choice needs a row of its own; everything else sits under the name.
const choiceOf = (r: Row): FileInfo[] => (r.file?.status === 'awaiting_choice' ? [r.file] : []);
// The status line says only what is worth saying: work in progress, a problem, or a
// wait. A stored file that is not a PDF is simply not read, so it says nothing.
const needsStatus = (f: FileInfo) => !!processing.jobs[f.id] || (f.status !== 'ready' && !(f.status === 'stored' && f.kind !== 'pdf'));
const progress = (f: FileInfo) => (f.pageCount ? Math.min(100, f.pagesRead / f.pageCount * 100) : 0);
async function load() {
  clearTimeout(timer);
  // The attachments-only view has no library to read, so there is nothing to fetch.
  if (props.chatOnly) { files.value = []; return; }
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
  } catch (e) {
    if (request === sequence) {
      error.value = (e as Error).message;
      // The library failed, but chat attachments still list: they are not left waiting on it.
      if (files.value === null && props.attachments !== undefined) files.value = [];
    }
  }
  if (request === sequence && props.active && !document.hidden && files.value?.some(f => f.status === 'processing')) timer = setTimeout(load, 3000);
}
watch(() => [props.active, props.projectId, props.chatOnly], () => { if (!props.active) menu.value = null; files.value = null; void load(); }, { immediate: true });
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
  if (file.size > limits.value.fileMaxBytes) { row.error = t('File exceeds the maximum size.'); return; }
  let body: Blob = file;
  const image = file.type.startsWith('image/') || (!file.type && /\.(heic|heif|avif|jpe?g|png|webp|gif|svg)$/i.test(file.name));
  try { if (image) body = await processImageWithFallback(file); } catch (e) { row.error = e instanceof Error ? e.message : t('Could not process image.'); return; }
  const params = new URLSearchParams({ name: image ? imageName(file.name, body.type) : file.name });
  if (props.projectId) params.set('projectId', props.projectId);
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/files?${params}`); xhr.setRequestHeader('content-type', body.type || 'application/octet-stream');
  xhr.upload.onprogress = e => { if (e.lengthComputable) row.percent = Math.round(e.loaded / e.total * 100); };
  xhr.onerror = () => { row.error = t('Upload failed.'); };
  xhr.onload = async () => {
    if (xhr.status < 200 || xhr.status >= 300) { try { row.error = JSON.parse(xhr.responseText).error || t('Upload failed.'); } catch { row.error = t('Upload failed.'); } }
    else {
      const result = JSON.parse(xhr.responseText) as FileReply;
      if (image && limits.value?.keepOriginalImages) {
        try { await uploadOriginal(result.file.id, file); }
        catch (e) { row.error = t('Could not save original: {error}', { error: e instanceof Error ? e.message : t('Upload failed.') }); void load(); return; }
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
// The page's drop area (FileDropZone) hands dropped files here. The attachments-only
// view has nowhere to upload to, so it takes none.
function addFiles(list: File[]) { if (props.chatOnly) return; for (const f of list) upload(f); }
defineExpose({ addFiles });
async function remove() { if (!deleting.value) return; deletingBusy.value = true; deleteError.value = ''; try { await api.del(url(deleting.value)); processing.stop(deleting.value.id); deleting.value = undefined; await load(); } catch (e) { deleteError.value = (e as Error).message; } finally { deletingBusy.value = false; } }
function use(f: FileInfo) { menu.value = null; if (!panels.closeAll()) return; chat.newChat({ folder: props.projectName || null }); chat.draft = [`Please use ${f.name} (file ID: ${f.id}).`, chat.draft.trim()].filter(Boolean).join('\n\n'); chat.focusTick++; }
async function download(f: FileInfo) { menu.value = null; try { await api.download(`${url(f)}/content?raw=1`, f.name); } catch (e) { error.value = (e as Error).message; } }
async function read(f: FileInfo, mode: 'all' | 'on_demand' | 'paused') { try { await api.post(`${url(f)}/read`, { mode }); await load(); } catch (e) { error.value = (e as Error).message; } }
function status(f: FileInfo) { const job = processing.jobs[f.id]; if (job) return job.error ? t('Failed: {error}', { error: job.error }) : t('Reading {done} of {total}', { done: job.done, total: job.total || '?' }); return ({ stored: t('Stored, not read'), processing: t('Reading {done} of {total}', { done: f.pagesRead, total: f.pageCount ?? '?' }), awaiting_choice: t('Needs your choice'), ready: t('Ready'), partial: t('Partly read'), failed: t('Failed') })[f.status]; }
function statusIcon(f: FileInfo) { const job = processing.jobs[f.id]; if (job) return job.error ? 'x' : 'doing'; return f.status === 'ready' ? 'check' : f.status === 'failed' ? 'x' : f.status === 'processing' ? 'doing' : 'todo'; }
// Use in chat: a chat attachment goes by its own action (it may be an image, which
// stages its bytes again); a library file by the file's ID, as before.
function useRow(r: Row) { menu.value = null; if (r.att) r.att.use(); else if (r.file) use(r.file); }
// "Go to chat" from the menu or the chat link: the chat is where the attachment was sent.
function goChat(r: Row) { menu.value = null; if (r.att) emit('goToChat', r.att.chatId); }
function downloadRow(r: Row) { if (r.file) void download(r.file); }
function askDelete(r: Row) { if (!r.file) return; menu.value = null; deleteError.value = ''; deletingAttached.value = !!r.att; deleting.value = r.file; }
// Previous versions: the model edits text files in place and keeps earlier versions.
const versionsOf = ref<Row>();
const versionList = ref<FileVersionInfo[] | null>(null);
const versionError = ref('');
const versionBusy = ref(false);
let versionFocusKey = '';
let versionRequest = 0;
const canVersion = (r: Row) => !!r.file && versionableText({ kind: r.file.kind, name: r.file.name });
const versionTime = (ms: number) => new Date(ms).toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
async function askVersions(r: Row) {
  if (!r.file) return;
  menu.value = null; versionFocusKey = r.key; versionsOf.value = r; versionList.value = null; versionError.value = ''; versionBusy.value = false;
  const request = ++versionRequest;
  try { const reply = await api.get<FileVersionsReply>(`${url(r.file)}/versions`); if (request === versionRequest) versionList.value = reply.versions; }
  catch (e) { if (request === versionRequest) { versionError.value = (e as Error).message || t('Could not load versions.'); versionList.value = []; } }
}
function closeVersions() { if (versionBusy.value) return; versionRequest++; versionsOf.value = undefined; }
async function viewVersion(v: FileVersionInfo) {
  const f = versionsOf.value?.file; if (!f || versionBusy.value) return;
  versionBusy.value = true; versionError.value = '';
  try { const text = await (await api.blob(`${url(f)}/versions/${v.version}/content?raw=1`)).text(); viewer.show([{ kind: 'text', name: t('{name} (version {version})', { name: f.name, version: v.version }), text }]); }
  catch (e) { versionError.value = (e as Error).message || t('Could not load this version.'); }
  finally { versionBusy.value = false; }
}
async function restoreVersion(v: FileVersionInfo) {
  const f = versionsOf.value?.file; if (!f || versionBusy.value) return;
  versionBusy.value = true; versionError.value = '';
  try {
    const reply = await api.post<FileVersionRestoreReply>(`${url(f)}/versions/${v.version}/restore`);
    versionList.value = reply.versions; sequence++;
    const current = files.value?.find(x => x.id === reply.file.id);
    if (current) Object.assign(current, reply.file);
    if (props.active) void load();
  } catch (e) { versionError.value = (e as Error).message || t('Could not restore this version.'); }
  finally { versionBusy.value = false; }
}
function focusVersionRow() {
  const buttons = results.value?.querySelectorAll<HTMLButtonElement>('[data-row-actions]');
  (Array.from(buttons ?? []).find(item => item.dataset.rowActions === versionFocusKey) ?? results.value?.parentElement?.querySelector<HTMLInputElement>('input[type="search"]'))?.focus();
}
function askRename(r: Row) {
  menu.value = null; renaming.value = r; renameFocusKey = r.key; renameError.value = '';
  renameName.value = r.name.slice(0, r.name.length - fileExtension(r.name).length);
  void nextTick(() => { renameInput.value?.focus(); renameInput.value?.select(); });
}
function focusRenameRow() {
  const buttons = results.value?.querySelectorAll<HTMLButtonElement>('[data-row-actions]');
  const button = Array.from(buttons ?? []).find(item => item.dataset.rowActions === renameFocusKey);
  (button ?? results.value?.parentElement?.querySelector<HTMLInputElement>('input[type="search"]'))?.focus();
}
async function saveRename() {
  const row = renaming.value;
  if (!row || !renameValid.value || renameBusy.value) return;
  renameBusy.value = true; renameError.value = '';
  try {
    const name = renameName.value.trim() + renameSuffix.value;
    if (row.file) {
      const result = await api.patch<FileReply>(url(row.file), { name });
      sequence++;
      const current = files.value?.find(file => file.id === result.file.id);
      if (current) Object.assign(current, result.file);
      if (props.active) void load();
    } else if (row.att?.documentId) await api.patch<RenameDocumentReply>(`/api/documents/${encodeURIComponent(row.att.documentId)}`, { name });
    row.att?.rename?.(renameName.value.trim(), name);
    renaming.value = undefined;
  } catch (e) { renameError.value = (e as Error).message; }
  finally { renameBusy.value = false; }
}
</script>

<template>
  <div class="library">
    <div class="page-toolbar library-toolbar"><input v-model="query" type="search" :placeholder="t('Search by name or chat')" :aria-label="t('Search files')"><div v-if="kinds.length > 1" class="library-filters"><button type="button" :aria-pressed="kind === 'all'" @click="kind = 'all'">{{ t('All') }}</button><button v-for="k in kinds" :key="k" type="button" :aria-pressed="kind === k" @click="kind = k">{{ kindLabel(k) }}</button></div><button v-if="!chatOnly" type="button" class="primary" @click="input?.click()">{{ t('Upload') }}</button><input ref="input" class="visually-hidden" type="file" multiple tabindex="-1" @change="picked"></div>
    <p v-if="error" role="alert">{{ error }}</p>
    <TransitionGroup name="library-row" tag="div"><div v-for="u in uploads" :key="u.key" class="library-upload-row"><span>{{ u.name }}</span><span v-if="u.error" role="alert"><Icon name="x" /> {{ t('Failed: {error}', { error: u.error }) }} <button type="button" class="link" @click="uploads = uploads.filter(x => x.key !== u.key)">{{ t('Dismiss') }}</button></span><span v-else role="status"><Icon name="doing" /> {{ t('Uploading {percent}%', { percent: u.percent }) }}</span></div></TransitionGroup>
    <div ref="results" class="library-results" :class="{ resizing }"><Transition name="library-filter" mode="out-in" @before-leave="beforeFilterLeave" @enter="enterFilter" @after-enter="afterFilterEnter"><div :key="`${kind}:${query}`"><p v-if="rows === null" class="empty">{{ t('Loading…') }}</p><p v-else-if="!shown.length" class="empty">{{ rows.length ? t('No file matches.') : t('No files yet.') }}</p>
    <table v-else class="data-table library-table"><thead><tr><th>{{ t('Name') }}</th><th v-if="showChat" class="library-col-chat library-detail">{{ t('Chat') }}</th><th class="library-col-size num library-detail">{{ t('Size') }}</th><th class="library-col-date num library-detail">{{ t('Added') }}</th><th class="library-col-actions"><span class="visually-hidden">{{ t('Actions') }}</span></th></tr></thead><tbody>
      <template v-for="r in shown" :key="r.key"><tr :class="{ 'library-has-extra': choiceOf(r).length }"><td><div class="library-file"><span class="files-icon" :class="{ openable: r.open }" :data-kind="iconName(r)" @click="r.open?.()"><Icon :name="iconName(r)" /></span><span class="files-text"><component :is="r.open ? 'button' : 'span'" :type="r.open ? 'button' : undefined" :class="r.open ? 'files-main' : 'files-main-static'" :title="r.open ? t('Open {name}', { name: r.name }) : undefined" @click="r.open?.()"><span class="library-name">{{ r.name }}</span></component><small class="library-mobile-meta">{{ mobileMeta(r) }}</small><template v-if="r.file"><span v-if="needsStatus(r.file)" class="library-state"><span class="library-status" :data-status="r.file.status"><Icon :name="statusIcon(r.file)" /> {{ status(r.file) }}</span><button v-if="r.file.status === 'processing'" type="button" class="link" @click="read(r.file, 'paused')">{{ t('Pause') }}</button><button v-if="r.file.status === 'failed' && r.file.pageCount" type="button" class="link" @click="read(r.file, 'all')">{{ t('Retry') }}</button></span><span v-if="r.file.status === 'processing' && r.file.pageCount" class="library-progress"><span :style="{ width: `${progress(r.file)}%` }" /></span><span v-if="r.file.error" class="library-error">{{ r.file.error }}</span></template></span></div></td>
        <td v-if="showChat" class="library-detail"><button v-if="r.att && r.att.chatTitle" type="button" class="files-chat-link" :title="t('Go to {title}', { title: r.att.chatTitle })" @click="goChat(r)">{{ r.att.chatTitle }}</button><span v-else class="muted">—</span></td>
        <td class="num library-detail">{{ r.file ? size(r.file.size) + (r.file.storage === 'r2' ? ' · R2' : '') : '—' }}</td>
        <td class="num muted library-detail">{{ when(r.createdAt) }}</td>
        <td><div class="library-actions"><button type="button" class="icon-btn" :data-row-actions="r.key" :aria-label="t('Actions for {name}', { name: r.name })" :aria-expanded="menu === r.key" @click="menu = menu === r.key ? null : r.key"><Icon name="more" /></button><Popover v-if="menu === r.key" class="library-menu" side="right" :aria-label="t('Actions for {name}', { name: r.name })"><button type="button" class="pop-item" :disabled="!!r.att?.useBlocked" :title="r.att?.useBlocked || undefined" @click="useRow(r)">{{ t('Use in chat') }}</button><button v-if="r.att" type="button" class="pop-item" @click="goChat(r)">{{ t('Go to chat') }}</button><button v-if="r.file" type="button" class="pop-item" @click="downloadRow(r)">{{ t('Download') }}</button><button v-if="canVersion(r)" type="button" class="pop-item" @click="askVersions(r)">{{ t('Previous versions') }}</button><button v-if="r.file || r.att?.documentId" type="button" class="pop-item" @click="askRename(r)">{{ t('Rename') }}</button><button v-if="r.file" type="button" class="pop-item pop-danger" @click="askDelete(r)">{{ t('Delete') }}</button></Popover></div></td></tr>
      <tr v-for="f in choiceOf(r)" :key="`x:${r.key}`" class="library-extra"><td :colspan="showChat ? 5 : 4"><div class="library-choice"><p v-if="limits && !limits.canAutoRead">{{ t('No document model is configured.') }} <button v-if="session.me.isAdmin" type="button" class="link" @click="panels.openPanel(PANEL.DOCUMENTS)">{{ t('Open document settings') }}</button></p><template v-else-if="limits"><p v-if="estimates[f.id]">{{ t('Read all: {pages} pages, about {in} input and {out} output tokens.', { pages: estimates[f.id].pages, in: estimates[f.id].estimatedInputTokens.toLocaleString(locale), out: estimates[f.id].estimatedOutputTokens.toLocaleString(locale) }) }}</p><p v-else-if="estimateErrors[f.id]" role="alert">{{ t('Estimate unavailable: {error}', { error: estimateErrors[f.id] }) }} <button type="button" class="link" @click="estimate(f)">{{ t('Retry estimate') }}</button></p><p v-else>{{ t('Loading estimate...') }}</p><button type="button" class="primary" @click="read(f, 'on_demand')">{{ t('Read as needed') }}</button> <button type="button" :disabled="!estimates[f.id]" @click="read(f, 'all')">{{ t('Read all') }}</button></template></div></td></tr></template>
    </tbody></table></div></Transition></div>
    <p v-if="limits && !chatOnly" class="muted library-usage">{{ limits.quotaBytes ? t('{used} used of {quota}.', { used: size(limits.usedBytes), quota: size(limits.quotaBytes) }) : t('{used} used.', { used: size(limits.usedBytes) }) }}</p>
    <Transition name="library-dialog" @after-leave="focusRenameRow"><Modal v-if="renaming" labelledby="renameFileTitle" :title="t('Rename file')" @close="!renameBusy && (renaming = undefined)"><form class="modal-body" @submit.prevent="saveRename"><label for="renameFileName">{{ t('Name') }}</label><div class="rename-field"><input id="renameFileName" ref="renameInput" v-model="renameName" type="text"><span v-if="renameSuffix" class="muted">{{ renameSuffix }}</span></div><p v-if="renameError" role="alert">{{ renameError }}</p><div class="dialog-actions"><button type="button" :disabled="renameBusy" @click="renaming = undefined">{{ t('Cancel') }}</button><button type="submit" class="primary" :disabled="renameBusy || !renameValid">{{ t('Save') }}</button></div></form></Modal></Transition>
    <Transition name="library-dialog" @after-leave="focusVersionRow"><Modal v-if="versionsOf" labelledby="versionsFileTitle" :title="t('Previous versions')" :subtitle="versionsOf.name" @close="closeVersions"><div class="modal-body"><p v-if="versionList === null" class="muted" role="status">{{ t('Loading…') }}</p><template v-else><ul v-if="versionList.length > 1" class="version-list"><li v-for="v in versionList" :key="v.version" class="version-row"><span class="version-info"><span class="version-name">{{ t('Version {version}', { version: v.version }) }}<span v-if="v.current" class="version-badge">{{ t('Current') }}</span></span><small class="muted">{{ versionTime(v.createdAt) }} · {{ size(v.size) }}</small></span><span v-if="!v.current" class="version-actions"><button type="button" :disabled="versionBusy" :aria-label="t('View version {version}', { version: v.version })" @click="viewVersion(v)">{{ t('View') }}</button><button type="button" :disabled="versionBusy" :aria-label="t('Restore version {version}', { version: v.version })" @click="restoreVersion(v)">{{ t('Restore') }}</button></span></li></ul><p v-else-if="!versionError" class="muted">{{ t('No earlier versions. When the assistant edits this file, the previous version is kept here.') }}</p><p v-if="versionList.length > 1" class="muted version-note">{{ t('The last 5 earlier versions are kept.') }}</p></template><p v-if="versionError" role="alert">{{ versionError }}</p><div class="dialog-actions"><button type="button" :disabled="versionBusy" @click="closeVersions">{{ t('Close') }}</button></div></div></Modal></Transition>
    <Transition name="library-dialog"><Modal v-if="deleting" labelledby="deleteFileTitle" :title="t('Delete file?')" icon="trash" danger @close="!deletingBusy && (deleting = undefined)"><div class="modal-body"><p>{{ t('Delete “{name}”?', { name: deleting.name }) }}</p><p v-if="deletingAttached">{{ t('It stays in the chat it was attached to, so it is still listed here.') }}</p><p v-if="deleteError" role="alert">{{ deleteError }}</p><div class="dialog-actions"><button type="button" :disabled="deletingBusy" @click="deleting = undefined">{{ t('Cancel') }}</button><button type="button" class="primary danger-solid" :disabled="deletingBusy" @click="remove">{{ t('Delete file') }}</button></div></div></Modal></Transition>
  </div>
</template>
<style scoped>
.library { min-width: 0; }
.rename-field { display: flex; align-items: center; gap: .3rem; min-width: 0; }
.rename-field input { flex: 1; min-width: 0; }
.version-list { list-style: none; margin: 0; padding: 0; max-height: min(24rem, 60dvh); overflow-y: auto; }
.version-row { display: flex; align-items: center; justify-content: space-between; gap: .75rem; padding: .5rem 0; border-bottom: 1px solid var(--line); }
.version-row:last-child { border-bottom: 0; }
.version-info { display: flex; flex-direction: column; min-width: 0; }
.version-name { font-weight: 500; }
.version-badge { margin-left: .5rem; padding: .05rem .4rem; border: 1px solid var(--line); border-radius: var(--r-sm); color: var(--muted); font-size: var(--fs-meta); font-weight: 400; }
.version-actions { display: flex; flex: none; gap: .4rem; }
.version-note { font-size: var(--fs-meta); margin: .5rem 0 0; }
.library-filters { display: flex; flex-wrap: wrap; gap: .4rem; }
.library-filters [aria-pressed="true"] { background: var(--fg); color: var(--bg); }
.library-toolbar { flex-wrap: nowrap; } .library-toolbar > input[type="search"] { flex: 1 1 8rem; min-width: 0; } .library-toolbar > .primary { flex: none; }
.library-usage { font-size: var(--fs-meta); margin-top: .75rem; }
.library-choice { margin: 0 0 .25rem 2.625rem; padding: .75rem; border: 1px solid var(--line); border-radius: var(--r-sm); background: var(--panel); }
.library-results { transition: height var(--t-fast) var(--ease); } .library-results.resizing { overflow: clip; }
.library-table { width: 100%; table-layout: fixed; }
.library-table .library-col-chat { width: 28%; } .library-table .library-col-size { width: 7rem; } .library-table .library-col-date { width: 7.5rem; } .library-table .library-col-actions { width: 3rem; }
.library-table td { overflow-wrap: anywhere; vertical-align: middle; }
/* The global data table sets the first cell's left padding to 0; the hover background would then run into the icon. */
.library-table th:first-child, .library-table td:first-child { padding-left: .375rem; }
/* A gap before the next column, so a name that fills its cell does not touch the chat title. */
.library-table th:first-child, .library-table td:first-child { padding-right: 1rem; }
.library-table tbody tr:not(.library-has-extra, .library-extra):hover td { background: var(--accent-soft); }
.library-has-extra td { border-bottom: 0; }
.library-extra td { padding-top: 0; }
.library-error { color: var(--err); font-size: var(--fs-meta); }
.library-actions { position: relative; }
.library-file { display: flex; align-items: center; gap: .625rem; min-width: 0; padding: .25rem 0; }
.files-text { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; }
.files-main, .files-main-static { display: block; max-width: 100%; }
button.files-main { min-height: 0; padding: 0; border: 0; background: none; color: var(--fg); font: inherit; text-align: left; }
button.files-main:active:not(:disabled) { transform: none; }
.files-icon {
  flex: none; width: 2rem; height: 2rem; display: grid; place-items: center;
  border-radius: var(--r-sm); background: var(--panel); border: 1px solid var(--line); color: var(--muted);
}
.files-icon .ic { width: 1.25rem; height: 1.25rem; }
.files-icon.openable { cursor: pointer; }
/* The type reads at a glance from the icon's tint too, from the chart palette. */
.files-icon[data-kind="filePdf"] { color: var(--chart-8); }
.files-icon[data-kind="fileSheet"] { color: var(--chart-3); }
.files-icon[data-kind="fileCode"] { color: var(--chart-7); }
.files-icon[data-kind="image"] { color: var(--chart-1); }
/* Block, not the span's inline: an inline box ignores overflow, so a long name ran into the Chat column instead of ending in an ellipsis. */
.library-name { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.library-mobile-meta { display: none; }
.library-state { display: flex; flex-wrap: wrap; align-items: center; column-gap: .75rem; font-size: var(--fs-meta); }
.library-status { color: var(--muted); }
.library-status .ic { display: inline-block; width: 1rem; height: 1rem; vertical-align: middle; }
.library-state button.link {
  min-height: 0; padding: 0; border: 0; background: none; color: var(--fg); font: inherit;
  text-decoration: underline; text-decoration-color: var(--line); text-underline-offset: 2px;
}
.library-state button.link:hover { text-decoration-color: currentColor; }
[data-status="ready"] .ic { color: var(--ok); } [data-status="failed"] .ic { color: var(--err); }
.library-progress { display: block; width: min(12rem, 100%); height: 3px; margin-top: .25rem; background: var(--line); } .library-progress span { display: block; height: 100%; background: var(--fg); transition: width var(--t-med) var(--ease); }
.files-chat-link {
  max-width: 100%; min-height: 0; padding: 0; border: 0; background: none; color: var(--muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; font: inherit;
}
.files-chat-link:hover { color: var(--fg); text-decoration: underline; }
button.files-chat-link:active:not(:disabled) { transform: none; }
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
  /* The cells differ in height here, so the row carries the highlight, not each cell. */
  .library-table tbody tr:not(.library-has-extra, .library-extra):hover td { background: none; }
  .library-table tbody tr:not(.library-has-extra, .library-extra):hover { background: var(--accent-soft); }
  .library-table thead, .library-detail { display: none; }
  .library-table td:first-child { flex: 1; min-width: 0; }
  .library-table td:last-child { flex: 0 0 2.75rem; padding-left: 0; }
  /* Later in this block than the last-child rule, so the extra row keeps its left padding. */
  .library-table .library-extra td { flex: 1; padding-left: .375rem; }
  .library-actions > .icon-btn { width: 2.75rem; height: 2.75rem; }
  .library-state button.link { min-height: 2.75rem; padding: 0 .5rem; }
  .library-choice { margin-left: 0; }
  .library-mobile-meta { display: block; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font-size: var(--fs-meta); }
}
@media (prefers-reduced-motion: reduce) { .library-results, .library-row-enter-active, .library-row-leave-active, .library-progress span, .library-filter-enter-active, .library-filter-leave-active, .library-dialog-enter-active, .library-dialog-leave-active { transition: none; } }
</style>
