<script setup lang="ts">
/**
 * One chat in the sidebar. On hover or focus it shows one "…" button, the
 * same as a folder row; on touch a long press opens the menu. It pins it above the
 * folders, renames the title in place, or opens a deletion confirmation.
 * Moving chats into folders is done from the folder (FolderDialog), not here.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { FEATURE } from '../../../../shared/features.ts';
import { api } from '../../core/api.ts';
import { useChats, type ChatRow } from '../../stores/chats.ts';
import { useChat } from '../../stores/chat.ts';
import { useSession } from '../../stores/session.ts';
import Icon from '../../ui/Icon.vue';
import Popover from '../../ui/Popover.vue';
import Modal from '../../ui/Modal.vue';
import { t } from '../../i18n/i18n.ts';

const props = withDefaults(defineProps<{ chat: ChatRow, active: boolean, depth?: number }>(), { depth: 0 });
const emit = defineEmits<{ open: [] }>();
const chats = useChats();
const current = useChat();
const session = useSession();
const canDeleteFiles = computed(() => session.can(FEATURE.ATTACHMENTS));

const wrapEl = ref<HTMLElement>();
const menuBtn = ref<HTMLButtonElement>();
const menuOpen = ref(false);
const pop = ref<InstanceType<typeof Popover>>();
const editing = ref(false);
const draft = ref('');
const field = ref<HTMLInputElement>();
const deleting = ref(false);
const deleteFiles = ref(true);
const deleteBusy = ref(false);
const deleteError = ref('');

// A div with a click handler is unreachable without a mouse, so the row
// carries the button contract itself: focusable, named, activated by key.
function onKey(e: KeyboardEvent) {
  if (editing.value || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault(); // space would scroll the list instead
  emit('open');
}

// A long press on a touch screen (where the "…" button is not shown) and a right click.
function onContext(e: MouseEvent) {
  if (editing.value) return;
  e.preventDefault();
  menuOpen.value = true;
}
function closeMenu(refocus = false) {
  menuOpen.value = false;
  if (refocus) menuBtn.value?.focus();
}
function onDocPointer(e: PointerEvent) {
  // On a phone the menu is a sheet under body, outside the row.
  const t = e.target as Node;
  if (!wrapEl.value?.contains(t) && !pop.value?.el?.contains(t)) closeMenu();
}
function onDocKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
}
// Listening only while open: a long list would otherwise hold a listener per row.
watch(menuOpen, (open) => {
  if (open) {
    document.addEventListener('pointerdown', onDocPointer);
    document.addEventListener('keydown', onDocKey, true);
  } else {
    document.removeEventListener('pointerdown', onDocPointer);
    document.removeEventListener('keydown', onDocKey, true);
  }
});
onBeforeUnmount(() => { menuOpen.value = false; document.removeEventListener('pointerdown', onDocPointer); document.removeEventListener('keydown', onDocKey, true); });

function startEdit() {
  closeMenu();
  draft.value = props.chat.title;
  editing.value = true;
  nextTick(() => { field.value?.focus(); field.value?.select(); });
}
async function commit() {
  if (!editing.value) return;
  editing.value = false;
  const title = draft.value.trim();
  if (!title || title === props.chat.title) return;
  try {
    const renamed = await chats.renameChat(props.chat.id, title);
    if (current.chatId === props.chat.id && current.model.chat) current.model.chat.title = renamed;
  } catch (err) { current.addError(t('Could not rename the chat: {message}', { message: err.message })); }
}
function onFieldKey(e: KeyboardEvent) {
  e.stopPropagation();
  if (e.key === 'Enter') { e.preventDefault(); commit(); }
  if (e.key === 'Escape') { e.preventDefault(); editing.value = false; }
}

async function togglePin() {
  closeMenu();
  try { await chats.pinChat(props.chat.id, props.chat.pinned_at == null); } catch (err) { current.addError(t('Could not pin the chat: {message}', { message: err.message })); }
}

function confirmRemove() {
  closeMenu();
  deleteFiles.value = true;
  deleteError.value = '';
  deleting.value = true;
}
async function remove() {
  if (deleteBusy.value) return;
  deleteBusy.value = true;
  deleteError.value = '';
  const id = props.chat.id;
  try {
    await api.del(`/api/chats/${id}${canDeleteFiles.value && deleteFiles.value ? '?deleteFiles=true' : ''}`);
    deleting.value = false;
    await chats.load();
    if (current.chatId === id) current.newChat();
    current.forgetDraft(id);
  } catch (err) {
    deleteError.value = t('Could not delete the chat: {message}', { message: (err as Error).message });
  } finally { deleteBusy.value = false; }
}
</script>

<template>
  <div ref="wrapEl" class="chat-item-wrap" :class="{ 'menu-open': menuOpen }">
    <div class="chat-item" :class="{ active, editing, 'has-unread': chat.unread && !chat.running, fork: depth > 0 }"
         :style="depth ? { '--depth': Math.min(depth, 4) } : undefined" :tabindex="editing ? -1 : 0" role="button" :aria-current="active ? 'true' : undefined"
         @click="!editing && emit('open')" @keydown="onKey" @contextmenu="onContext">
      <Icon v-if="depth" class="fork-mark" name="fork" size=".8rem" aria-hidden="true" />
      <span v-if="chat.research && !editing" class="research-mark" role="img" :title="t('Deep Research')" :aria-label="t('Deep Research')"><Icon name="research" size=".9rem" /></span>
      <input v-if="editing" ref="field" v-model="draft" class="chat-rename" maxlength="120" :aria-label="t('Rename “{title}”', { title: chat.title })"
             @click.stop @keydown="onFieldKey" @blur="commit">
      <span v-else class="t" :title="depth ? t('Fork: {title}', { title: chat.title }) : undefined">{{ chat.title === 'New chat' ? t('New chat') : chat.title }}</span>
      <template v-if="!editing">
        <!-- A turn is the server's, not this tab's: a chat can be working with nothing watching it. -->
        <span v-if="chat.running" class="dot" :title="t('working')" :aria-label="t('working')" />
        <!-- An automation posted here and nobody has opened it since. -->
        <span v-else-if="chat.unread" class="unread" :title="t('new automation result')" :aria-label="t('new automation result')" />
        <span class="chat-actions">
          <button ref="menuBtn" class="chat-action" type="button" :title="t('Chat options')" :aria-label="t('Options for “{title}”', { title: chat.title })"
                  aria-haspopup="menu" :aria-expanded="menuOpen" @click.stop="menuOpen ? closeMenu() : (menuOpen = true)" @keydown.stop><Icon name="more" /></button>
        </span>
      </template>
    </div>
    <!-- Beside the row, not in it: the row is itself a button. -->
    <Popover v-if="menuOpen" ref="pop" side="right" class="row-menu" :aria-label="t('Chat “{title}”', { title: chat.title })">
      <button type="button" class="pop-item" role="menuitem" @click="togglePin">
        <Icon :name="chat.pinned_at != null ? 'unpin' : 'pin'" /><span class="pop-name">{{ chat.pinned_at != null ? t('Unpin') : t('Pin') }}</span>
      </button>
      <button type="button" class="pop-item" role="menuitem" @click="startEdit"><Icon name="edit" /><span class="pop-name">{{ t('Rename') }}</span></button>
      <hr class="pop-sep">
      <button type="button" class="pop-item pop-danger" role="menuitem" @click="confirmRemove">
        <Icon name="trash" /><span class="pop-name">{{ t('Delete') }}</span>
      </button>
    </Popover>
    <Modal v-if="deleting" labelledby="deleteChatTitle" :title="t('Delete chat')" icon="trash" danger @close="!deleteBusy && (deleting = false)">
      <form class="modal-body" @submit.prevent="remove">
        <p>{{ t('Delete “{title}” permanently? This cannot be undone.', { title: chat.title }) }}</p>
        <label v-if="canDeleteFiles" class="choice"><input v-model="deleteFiles" type="checkbox" :disabled="deleteBusy"><span>{{ t('Also delete files uploaded or created in this chat') }}</span></label>
        <div v-if="deleteError" class="organize-error" role="alert">{{ deleteError }}</div>
        <div class="dialog-actions">
          <button type="button" :disabled="deleteBusy" @click="deleting = false">{{ t('Cancel') }}</button>
          <button type="submit" class="primary danger-solid" :disabled="deleteBusy">{{ deleteBusy ? t('Deleting…') : t('Delete chat') }}</button>
        </div>
      </form>
    </Modal>
  </div>
</template>
