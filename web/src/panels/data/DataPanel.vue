<script setup lang="ts">
/**
 * Data: everything of this person's as one backup file, and a backup file
 * back in. What the file holds and what import does with it are the server's
 * (server/transfer/backup.ts); this page says so in words and reports back.
 */
import { computed, ref } from 'vue';
import { APP_NAME } from '../../../../shared/brand.ts';
import { api, BUFFERED_BACKUP_LIMIT, hasSavePicker } from '../../core/api.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { FEATURE } from '../../../../shared/features.ts';
import { useSession } from '../../stores/session.ts';
import { useChats } from '../../stores/chats.ts';
import { useTheme } from '../../stores/theme.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import Modal from '../../ui/Modal.vue';
import Switch from '../../ui/Switch.vue';
import { sizeText } from '../../core/size.ts';
import type { FullBackupInfo, FullRestoreQueued, FullRestoreStatus, ImportReply } from '../../../../shared/api.ts';


const session = useSession();
const manager = computed(() => Boolean(session.me.isAdmin) && session.can(FEATURE.SETTINGS));
const fullPassword = ref(''), fullRepeat = ref(''), fullBusy = ref(false), fullMessage = ref(''), fullDone = ref(false);
const restorePassword = ref(''), restoreFile = ref<File | null>(null), restoreDate = ref(t('Unknown'));
const restoreInput = ref<HTMLInputElement>(), restoreBusy = ref(false), restoreError = ref(''), restoreMessage = ref('');
const confirmRestore = ref(false), pending = ref<FullRestoreStatus['pending']>(null);
const passwordValid = computed(() => fullPassword.value.length >= 8 && fullPassword.value.length <= 1024 && fullPassword.value === fullRepeat.value);
const includeFiles = ref(true), fullInfo = ref<FullBackupInfo | null>(null);
const GIB = 1024 * 1024 * 1024;
const backupBytes = computed(() => fullInfo.value ? fullInfo.value.otherBytes + (includeFiles.value ? fullInfo.value.fileBytes : 0) : null);
const fileNote = computed(() => fullInfo.value ? (fullInfo.value.fileCount === 1 ? t('1 file · {size}', { size: sizeText(fullInfo.value.fileBytes) }) : t('{n} files · {size}', { n: fullInfo.value.fileCount.toLocaleString(locale), size: sizeText(fullInfo.value.fileBytes) })) : '—');
const sizeWarning = computed(() => {
  const bytes = backupBytes.value;
  if (bytes === null) return '';
  if (bytes > 4 * GIB) return t('Larger than the 4 GiB backup limit.');
  if (!hasSavePicker() && bytes > BUFFERED_BACKUP_LIMIT) return t('This browser can only download backups up to 256 MiB.');
  return '';
});
async function loadFullInfo() {
  try { fullInfo.value = await api.get<FullBackupInfo>('/api/full-backup'); }
  catch { fullInfo.value = null; }
}

async function downloadFull() {
  fullBusy.value = true; fullMessage.value = ''; fullDone.value = false;
  try {
    await api.fullBackup(fullPassword.value, includeFiles.value);
    fullPassword.value = ''; fullRepeat.value = '';
    fullMessage.value = t('Backup downloaded.'); fullDone.value = true;
  } catch (err) { if (!(err instanceof DOMException && err.name === 'AbortError')) fullMessage.value = t("Couldn't download: {error}", { error: err.message }); }
  finally { fullBusy.value = false; }
}
async function refreshPending() {
  if (!manager.value) return;
  try { pending.value = (await api.get<FullRestoreStatus>('/api/full-restore')).pending; }
  catch (err) { restoreError.value = t("Couldn't check restore status: {error}", { error: err.message }); }
}
async function selectRestore() {
  const input = restoreInput.value, file = input?.files?.[0];
  if (input) input.value = '';
  restoreFile.value = file ?? null; restoreDate.value = t('Unknown'); restoreError.value = '';
  if (!file) return;
  try {
    const header = await file.slice(0, 43).arrayBuffer(), view = new DataView(header);
    if (view.byteLength < 43 || view.getUint32(0, true) !== 0x04034b50 || view.getUint16(26, true) !== 13) return;
    const length = view.getUint32(18, true);
    if (length > 4096 || new TextDecoder().decode(header.slice(30, 43)) !== 'manifest.json') return;
    const manifest = JSON.parse(await file.slice(43, 43 + length).text());
    if (typeof manifest.date === 'string' && !Number.isNaN(Date.parse(manifest.date))) restoreDate.value = new Date(manifest.date).toLocaleString(locale);
  } catch { /* The server validates the archive and its date after upload. */ }
}
async function doRestore() {
  if (!restoreFile.value) return;
  confirmRestore.value = false; restoreBusy.value = true; restoreError.value = ''; restoreMessage.value = '';
  try {
    await api.uploadFullBackup<FullRestoreQueued>(restoreFile.value, restorePassword.value);
    restorePassword.value = ''; restoreFile.value = null;
    await refreshPending();
  } catch (err) { restoreError.value = t("Couldn't restore: {error}", { error: err.message }); }
  finally { restoreBusy.value = false; }
}
async function cancelPending() {
  restoreBusy.value = true; restoreError.value = ''; restoreMessage.value = '';
  try { await api.del('/api/full-restore'); await refreshPending(); restoreMessage.value = t('Pending restore cancelled.'); }
  catch (err) { restoreError.value = t("Couldn't cancel: {error}", { error: err.message }); }
  finally { restoreBusy.value = false; }
}
const included = computed(() => [
  t('Your chats, with tool output and token usage'),
  ...(session.can(FEATURE.FOLDERS) ? [t('Folders and their instructions')] : []),
  ...(session.can(FEATURE.AUTOMATIONS) ? [t('Automations')] : []),
  ...(session.can(FEATURE.MEMORY) ? [t('Your memories')] : []),
  ...(session.personal ? [t('Your instructions and theme')] : [])
]);

const exporting = ref(false);
const exportMsg = ref('');
async function exportAll() {
  exporting.value = true;
  exportMsg.value = '';
  try { await api.download('/api/export', 'peyk-backup.json'); }
  catch (err) { exportMsg.value = t("Couldn't export: {error}", { error: err.message }); }
  finally { exporting.value = false; }
}

const fileInput = ref<HTMLInputElement>();
const importing = ref(false);
const importErr = ref('');
const result = ref<ImportReply | null>(null);

const summary = computed(() => {
  const r = result.value;
  if (!r) return [];
  const lines = [r.chats ? (r.chats === 1 ? t('Imported 1 chat.') : t('Imported {n} chats.', { n: r.chats.toLocaleString(locale) })) : t('No new chats.')];
  if (r.skipped) lines.push(r.skipped === 1 ? t('1 chat was already here and left as it is.') : t('{n} chats were already here and left as they are.', { n: r.skipped.toLocaleString(locale) }));
  if (r.folders) lines.push(r.folders === 1 ? t('Added 1 folder.') : t('Added {n} folders.', { n: r.folders.toLocaleString(locale) }));
  if (r.automations) lines.push(r.automations === 1 ? t('Added 1 automation.') : t('Added {n} automations.', { n: r.automations.toLocaleString(locale) }));
  if (r.instructions === 'set') lines.push(t('Your instructions were set from the backup.'));
  if (r.instructions === 'kept') lines.push(t('Your current instructions were kept; the backup has different ones.'));
  return [...lines, ...r.notes];
});

async function onFile() {
  const input = fileInput.value;
  const file = input?.files?.[0];
  if (input) input.value = '';
  if (!file) return;
  importing.value = true;
  importErr.value = '';
  result.value = null;
  try {
    let doc: unknown;
    try { doc = JSON.parse(await file.text()); } catch { throw new Error(t('that file is not JSON; pick a {app} backup (.json)', { app: APP_NAME })); }
    const r = await api.post<ImportReply>('/api/import', doc);
    result.value = r;
    await useChats().load();
    if (r.instructions === 'set') await session.loadAccess();
    // With sign-in off the theme is the browser's to keep; with it on the server already took it.
    const theme = useTheme();
    if (r.theme !== null && theme.exists(r.theme)) await theme.pick(r.theme);
    else if (session.personal) await theme.load();
  } catch (err) {
    importErr.value = t("Couldn't import: {error}", { error: err.message });
  } finally {
    importing.value = false;
  }
}

const { isOpen } = usePanel(PANEL.DATA, { onOpen: () => { exportMsg.value = ''; importErr.value = ''; result.value = null; void refreshPending(); if (manager.value) void loadFullInfo(); } });
</script>

<template>
  <section :id="PANEL.DATA" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Data')">
    <div class="panel-head"><h2>{{ t('Data') }}</h2></div>
    <div class="settings-content">
      <section v-if="manager" class="set-group">
        <header><h3>{{ t('Full backup') }}</h3><p>{{ t('Chats, files, settings, keys and accounts. Files in R2 stay in R2; environment variables are left out.') }}</p></header>
        <div class="set-grid">
          <div class="switch-row"><label for="fullBackupIncludeFiles">{{ t('Include files') }}</label><Switch id="fullBackupIncludeFiles" :on="includeFiles" :label="t('Include files')" :toggle="async (next: boolean) => { includeFiles = next; }" />
            <small>{{ includeFiles ? fileNote : t('Left out. Restoring keeps the files already on that installation; on another computer they cannot be opened.') }}</small></div>
          <div><label for="fullBackupPassword">{{ t('Password') }}</label><input id="fullBackupPassword" v-model="fullPassword" type="password" autocomplete="new-password">
            <small>{{ fullPassword && fullPassword.length < 8 ? t('Use at least 8 characters.') : t('At least 8 characters. A forgotten password cannot be recovered.') }}</small></div>
          <div><label for="fullBackupRepeat">{{ t('Repeat password') }}</label><input id="fullBackupRepeat" v-model="fullRepeat" type="password" autocomplete="new-password">
            <small v-if="fullRepeat && fullRepeat !== fullPassword">{{ t('Passwords do not match.') }}</small></div>
        </div>
        <p v-if="sizeWarning" class="data-note" role="status">{{ sizeWarning }}</p>
        <div class="pw-actions"><button type="button" class="primary" :disabled="!passwordValid || fullBusy" @click="downloadFull">{{ fullBusy ? t('Preparing…') : t('Download full backup') }}</button>
          <span v-if="backupBytes !== null" class="backup-size">{{ t('About {size}', { size: sizeText(backupBytes) }) }}</span>
          <span class="pw-msg" :class="{ ok: fullDone }" role="status">{{ fullMessage }}</span></div>
      </section>
      <section v-if="manager" class="set-group">
        <header><h3>{{ t('Restore') }}</h3><p>{{ t("Replaces this installation's data and settings with the backup's. The current ones are kept in a pre-restore folder. Only restore a backup you made.") }}</p></header>
        <div class="set-grid">
          <div><label for="restoreChoose">{{ t('Backup file') }}</label>
            <div class="backup-pick"><button id="restoreChoose" type="button" :aria-label="t('Choose backup file')" :disabled="restoreBusy || !!pending" @click="restoreInput?.click()">{{ t('Choose backup…') }}</button>
              <input ref="restoreInput" type="file" accept=".zip,application/zip" hidden @change="selectRestore">
              <span v-if="restoreFile" class="backup-file-name">{{ restoreFile.name }}</span></div>
            <small>{{ t('A .zip from Download full backup.') }}</small></div>
          <div><label for="restorePassword">{{ t('Password') }}</label><input id="restorePassword" v-model="restorePassword" type="password" autocomplete="new-password" :disabled="restoreBusy || !!pending">
            <small>{{ t('The one set when the backup was downloaded.') }}</small></div>
        </div>
        <div class="pw-actions"><button type="button" class="primary" :disabled="restoreBusy || !!pending || !restoreFile || restorePassword.length < 8" @click="confirmRestore = true">{{ t('Restore') }}</button>
          <button v-if="pending && (pending.phase === 'ready' || pending.phase === 'interrupted')" type="button" :disabled="restoreBusy" @click="cancelPending">{{ t('Cancel pending restore') }}</button></div>
        <p v-if="pending" class="data-note" role="status">{{ pending.phase === 'ready' ? t('Restart {app} to finish restoring.', { app: APP_NAME }) : pending.phase === 'interrupted' ? t('The restore was interrupted and rolled back. Cancel it before trying again.') : t('A restore is {phase}.', { phase: pending.phase }) }}</p>
        <p v-if="pending && pending.includesFiles === false" class="data-note">{{ t('This backup has no files. The files on this installation are kept.') }}</p>
        <p v-if="restoreBusy" class="data-note" role="status">{{ t('Preparing restore…') }}</p>
        <p v-if="restoreMessage" class="data-note" role="status">{{ restoreMessage }}</p>
        <p v-if="restoreError" class="pw-msg" role="alert">{{ restoreError }}</p>
      </section>
      <Modal v-if="confirmRestore && restoreFile" labelledby="restoreTitle" :title="t('Replace and restore?')" danger @close="confirmRestore = false">
        <div class="modal-body"><p class="backup-file-name">{{ t('Replace this installation using {name}?', { name: restoreFile.name }) }}</p><p>{{ t('Backup date: {date}.', { date: restoreDate }) }}</p>
          <div class="dialog-actions"><button type="button" @click="confirmRestore = false">{{ t('Cancel') }}</button><button type="button" class="primary danger-solid" @click="doRestore">{{ t('Replace and restore') }}</button></div></div>
      </Modal>
      <section class="set-group">
        <header><h3>{{ manager ? t('Your chats (JSON)') : t('Export') }}</h3><p>{{ t('One file you can keep, or import here or on another {app}.', { app: APP_NAME }) }}</p></header>
        <ul class="data-list">
          <li v-for="item in included" :key="item">{{ item }}</li>
        </ul>
        <p class="data-note">{{ t("Not included: uploaded documents and images, and the server's own settings.") }}</p>
        <div class="pw-actions">
          <button class="primary" type="button" :disabled="exporting" @click="exportAll">{{ exporting ? t('Preparing…') : t('Download backup') }}</button>
          <span class="pw-msg" role="status">{{ exportMsg }}</span>
        </div>
      </section>
      <section class="set-group">
        <header><h3>{{ t('Import') }}</h3><p>{{ t('Adds the chats in a backup file to yours. Nothing you have is overwritten.') }}</p></header>
        <p class="data-note">{{ t('A chat that is already here is skipped, so importing the same file twice changes nothing. Automations come in paused.') }}</p>
        <div class="pw-actions">
          <button type="button" :disabled="importing" @click="fileInput?.click()">{{ importing ? t('Importing…') : t('Import backup…') }}</button>
          <input ref="fileInput" type="file" accept=".json,application/json" hidden @change="onFile">
          <span v-if="importErr" class="pw-msg" role="alert">{{ importErr }}</span>
        </div>
        <ul v-if="summary.length" class="data-list data-result" role="status">
          <li v-for="line in summary" :key="line">{{ line }}</li>
        </ul>
      </section>
    </div>
  </section>
</template>

<style scoped>
.backup-pick { display: flex; flex-wrap: wrap; align-items: center; gap: .75rem; min-width: 0; }
.backup-file-name { min-width: 0; overflow-wrap: anywhere; }
.backup-pick .backup-file-name { font-size: var(--fs-meta); color: var(--muted); }
.backup-size { font-size: var(--fs-meta); color: var(--muted); }
</style>
