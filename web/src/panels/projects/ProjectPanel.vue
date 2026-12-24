<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { useChats } from '../../stores/chats.ts';
import { useChat } from '../../stores/chat.ts';
import { usePanels, PANEL } from '../../stores/panels.ts';
import { useSession } from '../../stores/session.ts';
import { FEATURE } from '../../../../shared/features.ts';
import { usePanel } from '../usePanel.ts';
import FolderDialog, { type FolderDialogMode } from '../../chat/sidebar/FolderDialog.vue';
import Icon from '../../ui/Icon.vue';
import Popover from '../../ui/Popover.vue';
import LibraryTable from '../files/LibraryTable.vue';
import FileDropZone from '../files/FileDropZone.vue';
import ComposerBar from '../../chat/composer/ComposerBar.vue';
import AttachmentTray from '../../chat/composer/AttachmentTray.vue';
import VoiceRecorder from '../../chat/composer/VoiceRecorder.vue';
import { useAttachments } from '../../stores/attachments.ts';
import { locale, t } from '../../i18n/i18n.ts';
const chats = useChats();
const chat = useChat();
const attachments = useAttachments();
const bar = ref<InstanceType<typeof ComposerBar>>();
const voice = ref<InstanceType<typeof VoiceRecorder>>();
const panels = usePanels();
const session = useSession();
const project = computed(() => chats.projects.find(p => p.id === chats.selectedProjectId));
const rows = computed(() => chats.chats.filter(c => c.folder === project.value?.name));
const tab = ref<'chats' | 'files'>('chats');
const direction = ref<'forward' | 'back'>('forward');
function selectTab(next: 'chats' | 'files') { direction.value = next === 'files' ? 'forward' : 'back'; tab.value = next; }
const projectDrafts = reactive<Record<string, string>>({});
const message = computed({ get: () => project.value ? projectDrafts[project.value.id] || '' : '', set: (value: string) => { if (project.value) projectDrafts[project.value.id] = value; } });
const menu = ref(false);
const menuEl = ref<InstanceType<typeof Popover>>();
const menuAnchor = ref<HTMLElement>();
const dialog = ref<FolderDialogMode>();
const { isOpen } = usePanel(PANEL.PROJECT, { onOpen: () => chats.load(), onClose: () => { menu.value = false; } });
watch(project, (current, previous) => { if (!current && previous && isOpen.value) { dialog.value = undefined; panels.closeAll(); } });
function outside(e: PointerEvent) { if (menu.value && !menuAnchor.value?.contains(e.target as Node) && !menuEl.value?.el?.contains(e.target as Node)) menu.value = false; }
onMounted(() => document.addEventListener('pointerdown', outside));
onBeforeUnmount(() => document.removeEventListener('pointerdown', outside));
function action(mode: FolderDialogMode) { menu.value = false; dialog.value = mode; }
function openChat(id: string) { if (panels.closeAll()) chat.openChat(id); }
function onKey(e: KeyboardEvent) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!voice.value?.active) void newChat(); } }
async function newChat(voiceText?: string) {
  if (!project.value || !panels.closeAll()) return;
  const id = project.value.id;
  const text = [message.value.trim(), voiceText].filter(Boolean).join('\n\n');
  const staged = [...attachments.pending];
  chat.newChat({ folder: project.value.name });
  // What was already typed for a new chat waits in the box behind this message.
  const previousDraft = chat.draft;
  attachments.restorePending(staged);
  if (text || staged.length) {
    message.value = '';
    chat.draft = text;
    const sentIn = chat.model;
    // A refused message is back in the box of the chat it opened, where the error shows.
    await chat.send(Boolean(voiceText));
    if (previousDraft) chat.giveBack(sentIn, previousDraft, false);
  }
}
function closed() { dialog.value = undefined; if (!project.value) panels.closeAll(); }
const library = ref<InstanceType<typeof LibraryTable>>();
function dropped(files: File[]) { library.value?.addFiles(files); }
</script>
<template>
<section id="project" :class="{ open: isOpen }" :aria-label="t('Project')">
<!-- The drop area is the whole page, so it sits outside the scrolling box (the page scrolls inside it); the composer's own drop is kept. -->
<FileDropZone :enabled="tab === 'files'" :where="t('They will be added to this project')" @drop="dropped"><div class="project-scroll">
  <template v-if="project">
    <div class="panel-head"><Icon name="folder" /><h2>{{ project.name }}</h2><small :aria-label="project.memoryMode === 'isolated' ? t('Project-only memory') : t('Default memory')">{{ project.memoryMode === 'isolated' ? t('Project-only memory') : t('Default memory') }}</small><div ref="menuAnchor" class="project-menu"><button type="button" class="icon-btn" :aria-label="t('Project options')" :aria-expanded="menu" @click="menu = !menu"><Icon name="more" /></button><Popover v-if="menu" ref="menuEl" side="right" :aria-label="t('Project options')"><button type="button" class="pop-item" @click="action('edit')">{{ t('Rename and instructions') }}</button><button type="button" class="pop-item" @click="action('chats')">{{ t('Add or take out chats') }}</button><button type="button" class="pop-item pop-danger" @click="action('delete')">{{ t('Delete project') }}</button></Popover></div><button type="button" class="icon-btn panel-close" :aria-label="t('Close project')" @click="panels.closeAll()"><Icon name="x" /></button></div>
    <div class="project-content"><form class="project-new composer" @submit.prevent="voice?.active ? voice.submit() : newChat()" @dragover.prevent @drop.prevent="bar?.stageAll($event.dataTransfer?.files)"><AttachmentTray /><textarea v-model="message" class="composer-input" rows="1" :aria-label="t('New chat in {name}', { name: project.name })" :placeholder="t('New chat in {name}', { name: project.name })" @keydown="onKey" @paste="bar?.onPaste($event)" /><ComposerBar ref="bar" detached><VoiceRecorder ref="voice" delegated @transcript="newChat" /><button type="submit" class="primary composer-send" :aria-label="voice?.active ? t('Transcribe and send recording') : t('Send message')" :disabled="voice?.state === 'starting' || voice?.state === 'transcribing'"><Icon name="send" /></button></ComposerBar></form><div class="project-instructions"><p>{{ project.prompt || t('No project instructions.') }}</p><button type="button" class="link" @click="action('edit')">{{ t('Edit') }}</button></div><div class="project-tabs" role="tablist" @keydown.left.prevent="selectTab('chats')" @keydown.right.prevent="session.can(FEATURE.ATTACHMENTS) && selectTab('files')"><button type="button" role="tab" :aria-selected="tab === 'chats'" @click="selectTab('chats')">{{ t('Chats') }}</button><button v-if="session.can(FEATURE.ATTACHMENTS)" type="button" role="tab" :aria-selected="tab === 'files'" @click="selectTab('files')">{{ t('Files') }}</button></div>
      <Transition :name="`project-tab-${direction}`" mode="out-in"><div v-if="tab === 'chats'" key="chats" role="tabpanel"><p v-if="!rows.length" class="empty">{{ t('No chats in this project yet.') }}</p><ul v-else class="project-chat-list"><li v-for="row in rows" :key="row.id"><button type="button" @click="openChat(row.id)"><span>{{ row.title }}</span><time>{{ new Date(row.updated_at).toLocaleDateString(locale) }}</time></button></li></ul></div>
      <LibraryTable v-else ref="library" :key="project.id" :project-id="project.id" :project-name="project.name" :active="isOpen && tab === 'files'" /></Transition>
    </div>
    <Transition name="project-dialog"><FolderDialog v-if="dialog" :folder="project.name" :mode="dialog" @close="closed" /></Transition>
  </template>
</div></FileDropZone>
</section>
</template>
<style scoped>
/* The page itself does not scroll: .project-scroll does, inside the drop area, so the drop overlay stays in view. */
#project { display: none; position: absolute; inset: 0; z-index: 9; background: var(--bg); container-type: inline-size; overflow: hidden; }
#project.open { display: flex; flex-direction: column; }
.project-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.project-content { max-width: var(--measure); margin: auto; padding: 1.5rem; }
.panel-head h2 { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.panel-head small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.project-menu { flex: none; position: relative; margin-left: auto; }
.project-new { width: 100%; padding: .75rem; }
.project-instructions { display: flex; align-items: baseline; gap: .5rem; margin: .75rem 0; color: var(--muted); font-size: var(--fs-small); }
.project-instructions p { margin: 0; flex: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
.project-instructions button { padding: 0; border: 0; background: none; }
.project-tabs { display: flex; gap: 1rem; margin-bottom: 1rem; border-bottom: 1px solid var(--line); }
.project-tabs button { background: transparent; box-shadow: none; border: 0; border-bottom: 2px solid transparent; border-radius: 0; }
.project-tabs button[aria-selected="true"] { border-bottom-color: var(--fg); }
.project-tab-forward-enter-active, .project-tab-forward-leave-active, .project-tab-back-enter-active, .project-tab-back-leave-active { transition: opacity var(--t-med) var(--ease), transform var(--t-med) var(--ease); }
.project-tab-forward-enter-from, .project-tab-back-leave-to { opacity: 0; transform: translateX(8px); }
.project-tab-back-enter-from, .project-tab-forward-leave-to { opacity: 0; transform: translateX(-8px); }
.project-dialog-enter-active, .project-dialog-leave-active { transition: opacity var(--t-fast) var(--ease); }
.project-dialog-enter-from, .project-dialog-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) { .project-dialog-enter-active, .project-dialog-leave-active, .project-tab-forward-enter-active, .project-tab-forward-leave-active, .project-tab-back-enter-active, .project-tab-back-leave-active { transition: none; } }

.project-chat-list { list-style: none; padding: 0; }
.project-chat-list li { border-bottom: 1px solid var(--line); }
.project-chat-list button { display: flex; width: 100%; justify-content: space-between; gap: 1rem; padding: .7rem; border: 0; border-radius: 0; background: transparent; text-align: left; }
.project-chat-list time { color: var(--muted); white-space: nowrap; }
/* The first row keeps the bar's height, so the title and buttons stay level with
   the shell's sidebar button; the memory line sits close under the title. */
@container (max-width: 480px) { .panel-head { height: auto; flex-wrap: wrap; row-gap: 0; padding-bottom: .25rem; } .panel-head h2 { flex: 1 1 55%; min-height: var(--bar); align-content: center; } .panel-head small { order: 4; flex: 0 0 100%; margin-top: -.75rem; padding-left: 2rem; font-size: var(--fs-meta); color: var(--muted); } }
</style>
