<script setup lang="ts">
/**
 * A question the person asked: a bubble, with its attachments. One that is in
 * the store (it has a seq) can be copied, edited, asked again, forked or
 * deleted; each change says what it will do first (HistoryDialog). Editing
 * opens a small composer in place, with the + and the model chip: files kept,
 * dropped or added there go along only when it is resubmitted.
 */
import { computed, nextTick, ref } from 'vue';
import { isUploading, type UserItem, type Img } from '../../model/turn_model.ts';
import { isDictatedDraft } from '../../model/dictation.ts';
import { useChat } from '../../stores/chat.ts';
import { useViewer, type ViewItem } from '../../stores/viewer.ts';
import Icon from '../../ui/Icon.vue';
import ComposerBar from '../composer/ComposerBar.vue';
import MessageInput from '../composer/MessageInput.vue';
import AttachmentTray from '../composer/AttachmentTray.vue';
import VoiceRecorder from '../composer/VoiceRecorder.vue';
import { preserveStudyMarker, stripStudyMarker } from '../../../../shared/study_results.ts';
import { DOCUMENT_ONLY, IMAGE_ONLY, isAttachmentOnly } from '../../../../shared/attachment_only.ts';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ item: UserItem }>();
const chat = useChat();

const editing = computed(() => chat.editing === props.item.id);
// The edit itself is the store's, so a chat redrawn in the background does not lose it.
const text = computed({ get: () => chat.questionEdit?.text ?? '', set: (value) => { if (chat.questionEdit) chat.questionEdit.text = value; } });
const keptDocs = computed(() => chat.questionEdit?.docs ?? new Set<string>());
const keptImages = computed(() => chat.questionEdit?.images ?? new Set<number>());
const saving = computed(() => chat.applying === chat.chatId);
const area = ref<InstanceType<typeof MessageInput>>();
const bar = ref<InstanceType<typeof ComposerBar>>();
const voice = ref<InstanceType<typeof VoiceRecorder>>();
// The text as the last dictation left it; a hand edit makes it differ and drops the note.
let dictated: string | null = null;
const copied = ref(false);

/** What the person wrote: empty when they sent only files. */
const written = computed(() => {
  const shown = stripStudyMarker(props.item.text).trim();
  return (props.item.docs.length || props.item.images.length) && isAttachmentOnly(shown) ? '' : shown;
});
const keepsFiles = computed(() => keptDocs.value.size > 0 || keptImages.value.size > 0);

const src = (img: Img) => `data:${img.mime};base64,${img.dataBase64 ?? img.data}`;
const rows = computed(() => Math.min(12, text.value.split('\n').length + 1));
const wire = (img: Img) => ({ mime: img.mime, data: img.data ?? img.dataBase64 });
// Opens in the app's viewer, stepping through this message's other files.
const viewer = useViewer();
function view(kind: 'doc' | 'image', i: number) {
  const list: ViewItem[] = [
    ...props.item.docs.map((d): ViewItem => ({ kind: 'document', name: d.filename, id: d.id })),
    ...props.item.images.map((img, j): ViewItem => ({ kind: 'image', name: img.filename || t('image {n}', { n: j + 1 }), src: src(img), edit: {} }))
  ];
  viewer.show(list, kind === 'doc' ? i : props.item.docs.length + i);
}

function beginEdit() {
  if (chat.busy || props.item.seq == null) return;
  dictated = null;
  chat.beginEdit({
    seq: props.item.seq, text: written.value,
    docs: new Set(props.item.docs.map((d) => d.id)), images: new Set(props.item.images.map((_, i) => i))
  });
  nextTick(() => { area.value?.focus(); });
}
const cancel = () => chat.beginEdit(null);

function toggle<T>(set: Set<T>, v: T) { if (set.has(v)) set.delete(v); else set.add(v); }

async function save() {
  const next = text.value.trim();
  const { docs, images, seq } = props.item;
  if ((!next && !keepsFiles.value) || seq == null) return;
  const voiceTranscript = isDictatedDraft(text.value, dictated);
  // The box stays, with the text, until the edit is saved; the store closes it then.
  await chat.askAction({
    kind: 'edit-question', itemId: props.item.id, seq,
    payload: {
      seq,
      message: preserveStudyMarker(next || (keptDocs.value.size ? DOCUMENT_ONLY : IMAGE_ONLY), props.item.text),
      documentIds: docs.filter((d) => keptDocs.value.has(d.id)).map((d) => d.id),
      removeDocumentIds: docs.filter((d) => !keptDocs.value.has(d.id)).map((d) => d.id),
      images: images.filter((_, i) => keptImages.value.has(i)).map(wire),
      ...(voiceTranscript ? { voiceTranscript: true } : {})
    }
  });
}

// The transcript goes after the edited text, then the normal resubmit runs. If the
// person backs out of the confirmation, or it fails, the text stays in the box.
function onDictated(spoken: string) {
  text.value = [text.value.trim(), spoken].filter(Boolean).join('\n\n');
  dictated = text.value;
  save();
}

// Retry means "this question again", with every attachment it was asked with.
function retry() {
  const { seq, text: message, docs, images } = props.item;
  if (seq == null) return;
  chat.askAction({ kind: 'retry', itemId: props.item.id, seq, payload: { seq, message, documentIds: docs.map((d) => d.id), images: images.map(wire) } });
}
function fork() { if (props.item.seq != null) chat.askAction({ kind: 'fork', itemId: props.item.id, seq: props.item.seq, at: 'question' }); }
function remove() { if (props.item.seq != null) chat.askAction({ kind: 'delete-question', itemId: props.item.id, seq: props.item.seq }); }

async function copy() {
  try {
    await navigator.clipboard.writeText(stripStudyMarker(props.item.text));
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* clipboard blocked: nothing to say */ }
}

function onKey(e: KeyboardEvent) {
  // While recording, Escape is left to bubble to the recorder, which cancels the recording only.
  if (e.key === 'Escape' && !voice.value?.active) { e.preventDefault(); e.stopPropagation(); cancel(); }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(pointer: coarse)').matches) { e.preventDefault(); if (!voice.value?.active) save(); }
}
</script>

<template>
  <div class="msg user" :class="{ editing }" :data-item="item.id">
    <div v-if="!editing && written" class="body">{{ written }}</div>
    <div v-if="!editing && item.docs.length" class="msg-attachments">
      <button v-for="(d, i) in item.docs" :key="d.id" type="button" class="attachment-chip" :class="{ uploading: isUploading(d) }"
              :disabled="isUploading(d)" :title="isUploading(d) ? t('Uploading {name}…', { name: d.filename }) : t('Open {name}', { name: d.filename })" @click="view('doc', i)">
        <span v-if="isUploading(d)" class="chip-spinner" aria-hidden="true" /><Icon v-else name="doc" size=".9rem" />{{ d.filename }}
        <span v-if="isUploading(d)" class="visually-hidden">{{ t('(uploading)') }}</span>
      </button>
    </div>
    <div v-if="!editing && item.images.length" class="msg-images">
      <button v-for="(img, i) in item.images" :key="i" type="button" class="msg-image-btn" :title="t('Open {name}', { name: img.filename || t('image') })" @click="view('image', i)">
        <img class="msg-image-thumb" :src="src(img)" :alt="img.filename || t('attached image')">
      </button>
    </div>
    <form v-if="editing" class="composer composer-inline" :class="{ 'voice-live': voice?.active }" :inert="saving" :aria-busy="saving" @submit.prevent="voice?.active ? voice.submit() : save()" @dragover.prevent @dragenter.prevent
          @drop.prevent="bar?.stageAll($event.dataTransfer?.files)">
      <div v-if="item.docs.length || item.images.length" class="edit-artifacts">
        <button v-for="d in item.docs" :key="d.id" type="button" class="attachment-chip removable" :class="{ removed: !keptDocs.has(d.id) }"
                :title="t('Click to drop this document from the resubmitted message')" @click="toggle(keptDocs, d.id)">{{ d.filename }}</button>
        <button v-for="(img, i) in item.images" :key="i" type="button" class="attachment-chip attachment-chip-image removable"
                :class="{ removed: !keptImages.has(i) }" :title="t('Click to drop this image from the resubmitted message')" @click="toggle(keptImages, i)">
          <img class="attachment-thumb" :src="src(img)" :alt="img.filename || t('attached image')">
        </button>
      </div>
      <AttachmentTray lane="edit" />
      <MessageInput ref="area" v-model="text" class="composer-input" :rows="rows" :aria-label="t('Edit question')" @keydown="onKey" @paste="bar?.onPaste($event)" @files="bar?.stageAll($event)" />
      <ComposerBar ref="bar" lane="edit">
        <VoiceRecorder ref="voice" edit @transcript="onDictated" />
        <button type="button" class="edit-cancel" @click="cancel">{{ t('Cancel') }}</button>
        <button type="submit" class="primary composer-send" :aria-label="t('Resubmit')" :title="voice?.active ? t('Transcribe and resubmit') : t('Resubmit (Enter)')"
                :disabled="chat.busy || saving || (!voice?.active && !text.trim() && !keepsFiles) || voice?.state === 'starting' || voice?.state === 'transcribing'">
          <Icon name="send" />
        </button>
      </ComposerBar>
    </form>
    <!-- One that has not been saved yet (the one being sent right now) gets no controls. -->
    <div v-if="item.seq != null && !editing" class="msg-tools">
      <button v-if="written" type="button" class="icon-btn" :title="copied ? t('Copied') : t('Copy question')" :aria-label="t('Copy question')" @click="copy">
        <Icon :name="copied ? 'check' : 'copy'" size="1rem" /></button>
      <button type="button" class="icon-btn" :title="t('Edit: rewrite this question and answer it again')" :aria-label="t('Edit question')"
              :disabled="chat.busy" @click="beginEdit"><Icon name="edit" size="1rem" /></button>
      <button type="button" class="icon-btn" :title="t('Retry: answer this question again from scratch')" :aria-label="t('Retry question')"
              :disabled="chat.busy" @click="retry"><Icon name="retry" size="1rem" /></button>
      <button type="button" class="icon-btn" :title="t('Fork: a new chat from here, listed under this one')" :aria-label="t('Fork from this question')"
              :disabled="chat.busy" @click="fork"><Icon name="fork" size="1rem" /></button>
      <button type="button" class="icon-btn" :title="t('Delete this question and everything after it')" :aria-label="t('Delete question')"
              :disabled="chat.busy" @click="remove"><Icon name="trash" size="1rem" /></button>
    </div>
  </div>
</template>
