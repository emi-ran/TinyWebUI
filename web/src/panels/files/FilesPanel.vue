<script setup lang="ts">
/**
 * Space: everything the person has attached, in one list, newest first. Two
 * sources feed it: the file library (what is stored, with its status) and the
 * documents and images attached in chats. A document attached in a chat is
 * one library file, so LibraryTable shows the two as one row. Images are only
 * in chats and are listed from there.
 * A document is stored once with its text and goes into another chat as is; an
 * image lives on the message that sent it, so reusing one stages its bytes again.
 * Read fresh on every open; nothing else reads this, so it stays local.
 */
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { t } from '../../i18n/i18n.ts';
import { FEATURE } from '../../../../shared/features.ts';
import { useSession } from '../../stores/session.ts';
import { useChat } from '../../stores/chat.ts';
import { useAttachments } from '../../stores/attachments.ts';
import { usePanels, PANEL } from '../../stores/panels.ts';
import { useViewer } from '../../stores/viewer.ts';
import type { Doc } from '../../model/turn_model.ts';
import Icon from '../../ui/Icon.vue';
import LibraryTable from './LibraryTable.vue';
import FileDropZone from './FileDropZone.vue';
import type { ChatAttachment } from './attachment.ts';
import { fileExtension } from '../../../../shared/files.ts';
import { usePanel } from '../usePanel.ts';

// The API now returns the library file a document was stored as (`fileId`); Doc
// in turn_model.ts predates it, so the row type adds it here.
type DocRow = Doc & { mime: string | null, created_at: number, chatId: string, chatTitle: string, fileId?: string | null };
type ImageRow = { messageId: number, index: number, chatId: string, chatTitle: string, filename: string | null, mime: string, created_at: number | null };

const session = useSession();
const chat = useChat();
const attachments = useAttachments();
const panels = usePanels();

const canDocs = computed(() => session.can(FEATURE.ATTACHMENTS));
const canImages = computed(() => session.can(FEATURE.IMAGES));
const docs = ref<DocRow[] | null>(null);
const images = ref<ImageRow[] | null>(null);
const error = ref('');

async function load() {
  error.value = '';
  const [d, i] = await Promise.allSettled([
    canDocs.value ? api.get('/api/documents') : Promise.resolve({ documents: [] }),
    canImages.value ? api.get('/api/images') : Promise.resolve({ images: [] })
  ]);
  docs.value = d.status === 'fulfilled' ? d.value.documents : [];
  images.value = i.status === 'fulfilled' ? i.value.images : [];
  const failed = [d, i].find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) error.value = t('Could not load everything: {error}', { error: failed.reason?.message || failed.reason });
}
const { isOpen } = usePanel(PANEL.FILES, { onOpen: load });
const library = ref<InstanceType<typeof LibraryTable>>();
function dropped(files: File[]) { library.value?.addFiles(files); }

const imageUrl = (i: ImageRow) => `/api/images/${i.messageId}/${i.index}`;
// Images sent before names were kept go by the chat they were sent in.
const imageName = (i: ImageRow) => i.filename || i.chatTitle;

// In the app's viewer, not a new tab.
const viewer = useViewer();
function openDoc(d: DocRow) { viewer.show([{ kind: 'document', name: d.filename, id: d.id }]); }
function openImage(i: ImageRow) { viewer.show([{ kind: 'image', name: imageName(i), src: imageUrl(i) }]); }
function goToChat(chatId: string) { if (panels.closeAll()) chat.openChat(chatId); }
// The page's ×: back to where a chat starts, as New chat in the sidebar does.
function toNewChat() { if (panels.closeAll()) chat.newChat(); }

// Reusing puts the file on the composer of the chat that is open, the same
// as picking it there; nothing is sent until the message is.
function useDoc(d: DocRow) {
  attachments.stageExisting(d);
  if (panels.closeAll()) chat.focusTick++;
}
async function useImage(i: ImageRow) {
  try {
    const blob = await api.blob(imageUrl(i));
    const ext = i.mime.split('/')[1] || 'png';
    const problem = attachments.stage(new File([blob], i.filename || `image.${ext}`, { type: i.mime }));
    if (problem) { error.value = problem; return; }
    if (panels.closeAll()) chat.focusTick++;
  } catch (err) {
    error.value = t('Could not use that image: {error}', { error: err.message });
  }
}

// null while either list is loading; LibraryTable shows "Loading…" until then.
const chatAttachments = computed<ChatAttachment[] | null>(() => {
  if (docs.value === null || images.value === null) return null;
  return [
    ...docs.value.map((d): ChatAttachment => ({
      key: `d:${d.id}`, name: d.filename, matchName: d.filename, mime: d.mime, chatId: d.chatId, chatTitle: d.chatTitle,
      createdAt: d.created_at, fileId: d.fileId ?? null, documentId: d.id,
      rename: (stem) => { for (const item of docs.value ?? []) if (item.id === d.id || (d.fileId && item.fileId === d.fileId)) item.filename = stem + fileExtension(item.filename); },
      open: () => openDoc(d), use: () => useDoc(d), useBlocked: ''
    })),
    ...images.value.map((i): ChatAttachment => ({
      key: `i:${i.messageId}:${i.index}`, name: imageName(i), matchName: i.filename || 'image', mime: i.mime,
      chatId: i.chatId, chatTitle: i.chatTitle, createdAt: i.created_at, fileId: null,
      rename: (_stem, name) => { i.filename = name; },
      open: () => openImage(i), use: () => useImage(i),
      useBlocked: session.modelAcceptsImages ? '' : t('The current model does not take images')
    }))
  ];
});
</script>

<template>
  <section id="files" :class="{ open: isOpen }" :aria-label="t('Space')">
    <div class="panel-head">
      <h2>{{ t('Space') }}</h2>
      <button type="button" class="icon-btn panel-close" :aria-label="t('Close Space')" :title="t('Close')" @click="toNewChat"><Icon name="x" /></button>
    </div>
    <!-- The drop area is the page below the header, not the list: the list scrolls, the area does not. -->
    <FileDropZone :enabled="canDocs" :where="t('They will be added to Space')" @drop="dropped">
      <div class="files-content">
        <div v-if="error" class="pop-note pop-warn files-error">{{ error }}</div>
        <LibraryTable ref="library" :active="isOpen" :chat-only="!canDocs" :attachments="chatAttachments" @go-to-chat="goToChat" />
      </div>
    </FileDropZone>
  </section>
</template>
