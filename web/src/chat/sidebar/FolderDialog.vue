<script setup lang="ts">
/**
 * A folder's dialogs, one job each:
 * - `new`: two steps. First its name and instructions, then (Next) the chats
 *   to bring in; nothing is created until the last step, so Cancel leaves no
 *   half-made folder behind.
 * - `edit`: its name and instructions.
 * - `chats`: which chats it holds. The chats in it collect at the top, each
 *   removable; the rest are a list under them to add from.
 * - `delete`: deleting it, asking first whether its chats stay (moved out to
 *   no folder, the default) or go with it.
 * This is the one place chats move between folders; a chat's own row only
 * renames or deletes it. The instructions go into every turn of the chats in
 * it, and a chat in a folder searches only the other chats in that folder
 * (search_chats), so both are said where the instructions are written.
 */
import { computed, nextTick, onMounted, ref } from 'vue';
import { api } from '../../core/api.ts';
import type { ProjectInfo, ProjectReply, ProjectsReply } from '../../../../shared/api.ts';
import { useChats } from '../../stores/chats.ts';
import { useChat } from '../../stores/chat.ts';
import Modal from '../../ui/Modal.vue';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

export type FolderDialogMode = 'new' | 'edit' | 'chats' | 'delete';
const props = defineProps<{ folder: string | null, mode: FolderDialogMode }>();
const emit = defineEmits<{ close: [] }>();
const chats = useChats();
const current = useChat();
const project = computed(() => chats.projects.find((p) => p.name === props.folder));
const filesAction = ref<'move' | 'delete'>('move');
const deletionInfo = ref<ProjectInfo>();
const loadingCounts = ref(props.mode === 'delete');
const memoryMode = ref<'shared' | 'isolated'>(project.value?.memoryMode || 'shared');
const fileAccess = ref<'shared' | 'isolated'>(project.value?.fileAccess || 'shared');

const step = ref<1 | 2>(props.mode === 'chats' ? 2 : 1);
const name = ref(props.folder || '');
const prompt = ref(props.folder ? chats.prompts[props.folder] || '' : '');
const error = ref('');
const saving = ref(false);
const nameEl = ref<HTMLInputElement>();
const findEl = ref<HTMLInputElement>();

/* ---------- the chats in it ---------- */

const inFolder = (folder: string | null | undefined) => Boolean(props.folder) && folder === props.folder;
const before = chats.chats.filter((c) => inFolder(c.folder)).map((c) => c.id);
/** In the order they were added, the ones already in it first. */
const picked = ref<string[]>([...before]);
const filter = ref('');
const byId = computed(() => new Map(chats.chats.map((c) => [c.id, c])));
const pickedRows = computed(() => picked.value.map((id) => byId.value.get(id)).filter((c) => c !== undefined));
const available = computed(() => {
  const q = filter.value.trim().toLowerCase();
  const taken = new Set(picked.value);
  return chats.chats.filter((c) => !taken.has(c.id) && (!q || c.title.toLowerCase().includes(q)));
});
const sameChats = computed(() => before.length === picked.value.length && before.every((id) => picked.value.includes(id)));
const n = (count: number) => (count === 1 ? t('{count} chat', { count }) : t('{count} chats', { count }));

function add(id: string) { picked.value.push(id); }
function remove(id: string) { picked.value = picked.value.filter((p) => p !== id); }

/* ---------- words ---------- */

const title = computed(() => {
  if (props.mode === 'new') return t('New project');
  if (props.mode === 'delete') return t('Delete “{folder}”?', { folder: props.folder ?? '' });
  return props.mode === 'edit' ? t('Name and instructions') : t('Chats in “{folder}”', { folder: props.folder ?? '' });
});
const subtitle = computed(() => {
  if (props.mode === 'new') return step.value === 1 ? t('Step 1 of 2: what it is') : t('Step 2 of 2: bring in chats, or skip this');
  if (props.mode === 'edit') return props.folder || '';
  if (props.mode === 'delete') {
    if (loadingCounts.value) return t('Loading counts...');
    if (!deletionInfo.value) return t('Counts unavailable');
    const c = deletionInfo.value.chatCount === 1 ? t('{count} chat', { count: deletionInfo.value.chatCount }) : t('{count} chats', { count: deletionInfo.value.chatCount });
    const f = deletionInfo.value.fileCount === 1 ? t('{count} file', { count: deletionInfo.value.fileCount }) : t('{count} files', { count: deletionInfo.value.fileCount });
    return `${c}, ${f}`;
  }
  return t('{chats} in it', { chats: n(picked.value.length) });
});
const submitLabel = computed(() => {
  if (props.mode === 'new') return step.value === 1 ? t('Next') : picked.value.length ? t('Create with {chats}', { chats: n(picked.value.length) }) : t('Create project');
  if (props.mode === 'delete') return t('Delete project');
  return t('Save');
});
const icon = computed(() => ({ new: 'folderPlus', edit: 'folder', chats: 'folderOpen', delete: 'trash' })[props.mode]);

/* ---------- saving ---------- */

function focusStep() { nextTick(() => (step.value === 1 ? nameEl.value : findEl.value)?.focus()); }

async function submit() {
  error.value = '';
  if (step.value === 1) {
    if (!name.value.trim()) { error.value = t('Give the project a name.'); nameEl.value?.focus(); return; }
    if (props.mode === 'new') {
      if (chats.folders.includes(name.value.trim())) { error.value = t('There is already a project with that name.'); nameEl.value?.focus(); return; }
      step.value = 2;
      focusStep();
      return;
    }
  }
  saving.value = true;
  try {
    if (props.mode === 'delete' && props.folder) {
      if (!deletionInfo.value) throw new Error(t('Project details are unavailable.'));
      await api.del(`/api/projects/${encodeURIComponent(deletionInfo.value.id)}?files=${filesAction.value}`);
      chats.expanded.delete(props.folder);
      await chats.load();
      if (!current.chatId && current.draftFolder === props.folder) current.newChat();
    } else if (props.mode === 'edit' && props.folder) {
      if (!project.value) throw new Error(t('Project details are unavailable.'));
      await api.patch(`/api/projects/${encodeURIComponent(project.value.id)}`, { name: name.value.trim(), prompt: prompt.value, memoryMode: memoryMode.value, fileAccess: fileAccess.value });
      if (chats.expanded.delete(props.folder)) chats.expanded.add(name.value.trim());
      if (!current.chatId && current.draftFolder === props.folder) current.draftFolder = name.value.trim();
      await chats.load();
    } else if (props.mode === 'chats' && props.folder) {
      if (!sameChats.value) await chats.setFolderChats(props.folder, picked.value);
    } else {
      const { project: created } = await api.post<ProjectReply>('/api/projects', { name: name.value.trim(), prompt: prompt.value, memoryMode: memoryMode.value, fileAccess: fileAccess.value });
      const folder = created.name;
      await chats.load();
      if (picked.value.length) await chats.setFolderChats(folder, picked.value);
      chats.expanded.add(folder);
    }
    emit('close');
  } catch (err) {
    error.value = err.message || t('Could not save the project.');
  } finally {
    saving.value = false;
  }
}

function back() { step.value = 1; error.value = ''; focusStep(); }

onMounted(async () => {
  if (props.mode !== 'delete') { focusStep(); return; }
  try {
    const reply = await api.get<ProjectsReply>('/api/projects');
    deletionInfo.value = reply.projects.find((item) => item.id === project.value?.id);
    if (!deletionInfo.value) throw new Error(t('Project details are unavailable.'));
  } catch (err) { error.value = (err as Error).message || t('Could not load project counts.'); }
  finally { loadingCounts.value = false; }
});
</script>

<template>
  <Modal id="folderDialog" labelledby="folderDialogTitle" :icon="icon" :danger="mode === 'delete'"
         :title="title" :subtitle="subtitle" @close="!saving && emit('close')">
    <form id="folderForm" class="modal-body" @submit.prevent="submit">
      <template v-if="mode === 'delete'">
        <p>{{ project?.memoryMode === 'isolated' ? t('Chats stay and leave the project. Project-only memories are deleted.') : t('Chats stay and leave the project. Its memories are kept and become general memories.') }}</p>
        <fieldset class="choice-list">
          <legend>{{ t('Its files') }}</legend>
          <label class="choice"><input v-model="filesAction" type="radio" name="projectFiles" value="move"><span><b>{{ t('Move files to Space') }}</b></span></label>
          <label class="choice"><input v-model="filesAction" type="radio" name="projectFiles" value="delete"><span><b>{{ t('Delete files') }}</b></span></label>
        </fieldset>
      </template>

      <template v-else-if="step === 1">
        <div class="field">
          <label class="field-label" for="folderName">{{ t('Name') }}</label>
          <input id="folderName" ref="nameEl" v-model="name" maxlength="40" autocomplete="off" :placeholder="t('e.g. Thesis, Client work')">
        </div>
        <fieldset class="choice-list">
          <legend>{{ t('Memory') }}</legend>
          <label class="choice"><input v-model="memoryMode" type="radio" name="memoryMode" value="shared"><span><b>{{ t('Default memory') }}</b><small>{{ t('Uses global memories and memories from shared projects.') }}</small></span></label>
          <label class="choice"><input v-model="memoryMode" type="radio" name="memoryMode" value="isolated"><span><b>{{ t('Project-only memory') }}</b><small>{{ t("Uses only this project's memories and files, not global ones.") }}</small></span></label>
        </fieldset>
        <fieldset v-if="memoryMode !== 'isolated'" class="choice-list">
          <legend>{{ t('File access') }}</legend>
          <label class="choice"><input v-model="fileAccess" type="radio" name="fileAccess" value="shared"><span><b>{{ t('All accessible files') }}</b><small>{{ t('Uses project files and your other accessible files.') }}</small></span></label>
          <label class="choice"><input v-model="fileAccess" type="radio" name="fileAccess" value="isolated"><span><b>{{ t('Project files only') }}</b><small>{{ t('Uses project files and files attached to this chat.') }}</small></span></label>
        </fieldset>
        <p v-else class="field-hint">{{ t("Project-only memory also limits files to this project and this chat's attachments.") }}</p>
        <div class="field">
          <label class="field-label" for="folderPrompt">{{ t('Instructions') }} <span class="field-optional">{{ t('optional') }}</span></label>
          <textarea id="folderPrompt" v-model="prompt" rows="5" maxlength="20000"
                    :placeholder="t('e.g. Answer as a reviewer of my thesis on coastal erosion. Cite sources.')" />
          <p class="field-hint">{{ t("Added to every request in this project's chats, after the system prompt and your own instructions.") }}</p>
        </div>
      </template>

      <template v-else>
        <div class="field">
          <span id="folderPickedLabel" class="field-label">{{ t('In this project') }} <span class="field-optional">{{ picked.length }}</span></span>
          <ul v-if="pickedRows.length" class="folder-picked" aria-labelledby="folderPickedLabel">
            <li v-for="c in pickedRows" :key="c.id">
              <Icon name="chat" class="folder-picked-icon" aria-hidden="true" />
              <span class="folder-picked-title" :title="c.title">{{ c.title }}</span>
              <button type="button" class="folder-picked-remove" :aria-label="t('Take “{title}” out of this project', { title: c.title })" :title="t('Take out')"
                      @click="remove(c.id)"><Icon name="x" /></button>
            </li>
          </ul>
          <p v-else class="folder-picked-empty">{{ t('Nothing yet. Pick chats from the list below.') }}</p>
        </div>
        <div class="field">
          <span id="folderAddLabel" class="field-label">{{ t('Add chats') }}</span>
          <input ref="findEl" v-model="filter" type="search" autocomplete="off" :placeholder="t('Find a chat')" :aria-label="t('Find a chat to add')">
          <ul class="folder-chats" aria-labelledby="folderAddLabel">
            <li v-for="c in available" :key="c.id">
              <button type="button" class="folder-chat" :title="c.folder ? t('Now in {folder}; adding moves it here', { folder: c.folder }) : t('Add to this project')" @click="add(c.id)">
                <Icon name="plus" class="folder-chat-add" aria-hidden="true" />
                <span class="folder-chat-title">{{ c.title }}</span>
                <span v-if="c.folder" class="folder-chat-from">{{ c.folder }}</span>
              </button>
            </li>
            <li v-if="!available.length" class="folder-chats-empty">
              {{ filter.trim() ? t('No chat matches.') : chats.chats.length ? t('Every chat is in this project.') : t('No chats yet.') }}
            </li>
          </ul>
          <p class="field-hint">{{ t('A chat from another project moves here. One taken out leaves its project.') }}</p>
        </div>
      </template>

      <div v-if="error" class="organize-error" role="alert">{{ error }}</div>
      <div class="dialog-actions">
        <button v-if="mode === 'new' && step === 2" type="button" class="dialog-back" @click="back"><Icon name="arrowLeft" /> {{ t('Back') }}</button>
        <button type="button" :disabled="saving" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="primary" :class="{ 'danger-solid': mode === 'delete' }" :disabled="saving || (mode === 'delete' && !deletionInfo)">{{ submitLabel }}</button>
      </div>
    </form>
  </Modal>
</template>

<style scoped>
#folderDialog[open] { display: flex; flex-direction: column; max-height: calc(100dvh - 2rem); }
#folderDialog :deep(.modal-head) { flex: none; }
#folderForm { min-height: 0; overflow-y: auto; }
</style>
