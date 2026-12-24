<script setup lang="ts">
/**
 * One assistant turn, as the person reads it: a quiet status while it works,
 * anything that needs them inline, and then the answer -- with the work
 * folded into one row above it and the cost in a meta line under it. A
 * settled answer can be copied, edited in place, forked from or deleted; each
 * change says what it will do first (HistoryDialog).
 */
import { computed, nextTick, onMounted, ref } from 'vue';
import { questionSeqs, type Turn, type ToolStep } from '../../model/turn_model.ts';
import ActivityDrawer from './ActivityDrawer.vue';
import ApprovalPrompt from './ApprovalPrompt.vue';
import QuestionCard from './QuestionCard.vue';
import Markdown from '../Markdown.vue';
import UsageLine from './UsageLine.vue';
import Icon from '../../ui/Icon.vue';
import { useChat } from '../../stores/chat.ts';
import { useViewer, type ViewItem } from '../../stores/viewer.ts';
import type { Img } from '../../model/turn_model.ts';
import { useSession } from '../../stores/session.ts';
import { useReadAloud } from '../../stores/read_aloud.ts';
import { FEATURE } from '../../../../shared/features.ts';
import { citationLabels } from '../../../../shared/citation.ts';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ turn: Turn, questionSeq: number | null }>();
const chat = useChat();
const viewer = useViewer();
const session = useSession();
const readAloud = useReadAloud();
const quizIdentity = computed(() => {
  const index = chat.model.items.indexOf(props.turn);
  const ordinal = chat.model.items.slice(0, index + 1).filter((item) => item.kind === 'turn').length;
  return `${chat.chatId}:${ordinal}`;
});
const quizResults = computed(() => chat.model.items.filter((item) => item.kind === 'user').map((item) => item.text));
const queuedQuizResults = computed(() => chat.model.queue.map((item) => item.content));
const sendQuiz = (text: string) => chat.send(false, text).then((sent) => sent === true);
const imageSrc = (img: Img) => `data:${img.mime};base64,${img.dataBase64 ?? img.data}`;
function viewImage(index: number) {
  const items: ViewItem[] = props.turn.images.map((img, i) => ({ kind: 'image', name: img.alt || img.filename || t('Generated image {n}', { n: i + 1 }), src: imageSrc(img), edit: {} }));
  viewer.show(items, index);
}

const hasActivity = computed(() => props.turn.activity.some((e) => e.kind !== 'usage'));
/** The row shows while working (it is the status line) and afterwards if there was work to fold. */
const showActivity = computed(() => !props.turn.done || hasActivity.value);
const stepOf = (id: string) => props.turn.activity.find((e): e is ToolStep => e.kind === 'tool' && e.id === id);
const rounds = computed(() => props.turn.usage.length);

const copied = ref(false);
async function copy() {
  try {
    await navigator.clipboard.writeText(citationLabels(props.turn.answer));
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1500);
  } catch { /* clipboard blocked: nothing to say */ }
}

/* ---------- changing it: only once it is settled and stored ---------- */

const stored = computed(() => props.turn.done && props.questionSeq != null);
// The edit itself is the store's, so a chat redrawn in the background does not lose it. A question answered more than once is edited at its last answer.
const editing = computed(() => {
  const edit = chat.answerEdit;
  if (!edit || !stored.value || edit.chatId !== chat.chatId || edit.seq !== props.questionSeq) return false;
  const seqs = questionSeqs(chat.model);
  return chat.model.items.findLast((item) => item.kind === 'turn' && seqs.get(item.id) === edit.seq)?.id === props.turn.id;
});
const text = computed({ get: () => chat.answerEdit?.text ?? '', set: (value) => { if (chat.answerEdit) chat.answerEdit.text = value; } });
const saving = computed(() => chat.applying === chat.chatId);
const area = ref<HTMLTextAreaElement>();

/** Grow with the text (wrapped lines included, which counting \n misses); CSS caps it at 60vh, then it scrolls. */
function fit() {
  const el = area.value;
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight + 2}px`;
}
function beginEdit() {
  if (chat.busy || props.questionSeq == null) return;
  chat.beginAnswerEdit({ seq: props.questionSeq, text: props.turn.answer });
  nextTick(() => { fit(); area.value?.focus(); });
}
const cancel = () => chat.beginAnswerEdit(null);
onMounted(() => { if (editing.value) fit(); });
async function save() {
  const content = text.value;
  const seq = props.questionSeq;
  if (!content.trim() || seq == null) return;
  if (content === props.turn.answer) { cancel(); return; }
  // The box stays, with the text, until the edit is saved; the store closes it then.
  await chat.askAction({ kind: 'edit-answer', itemId: props.turn.id, seq, content });
}
function fork() { if (props.questionSeq != null) chat.askAction({ kind: 'fork', itemId: props.turn.id, seq: props.questionSeq, at: 'answer' }); }
function remove() { if (props.questionSeq != null) chat.askAction({ kind: 'delete-answer', itemId: props.turn.id, seq: props.questionSeq }); }
function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); }
  // Answers are long and markdown: Enter is a new line here; Ctrl/Cmd+Enter saves.
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); }
}
</script>

<template>
  <div class="turn" :class="{ live: !turn.done }">
    <ActivityDrawer v-if="showActivity" :turn="turn" />
    <template v-for="p in turn.pending" :key="p.kind === 'approval' ? p.callId : p.qid">
      <ApprovalPrompt v-if="p.kind === 'approval'" :pending="p" :step="stepOf(p.callId)" />
      <QuestionCard v-else :pending="p" />
    </template>
    <div v-for="(n, i) in turn.notices" :key="`n${i}`" class="notice">{{ n }}</div>
    <div v-if="turn.images.length" class="msg-images generated-images">
      <button v-for="(img, i) in turn.images" :key="i" type="button" class="msg-image-btn" :aria-label="t('Open {name}', { name: img.alt || t('generated image') })" @click="viewImage(i)">
        <img class="msg-image-thumb" :src="imageSrc(img)" :alt="img.alt || t('Generated image')" />
      </button>
    </div>
    <div v-if="turn.answer && !editing" class="msg assistant answer" :class="{ final: turn.done, streaming: !turn.done }">
      <Markdown :text="turn.answer" :streaming="!turn.done" :identity="quizIdentity" :sent-results="quizResults" :queued-results="queuedQuizResults" :interactive="session.can(FEATURE.CHAT)" :send-result="sendQuiz" />
    </div>
    <form v-if="editing" class="composer composer-inline answer-edit" :inert="saving" :aria-busy="saving" @submit.prevent="save">
      <textarea ref="area" v-model="text" class="composer-input" rows="3" :aria-label="t('Edit answer')" spellcheck="true"
                @keydown="onKey" @input="fit" />
      <div class="composer-bar">
        <span class="edit-hint">{{ t('Markdown · Ctrl+Enter saves · Esc cancels') }}</span>
        <span class="grow" />
        <button type="button" class="edit-cancel" @click="cancel">{{ t('Cancel') }}</button>
        <button type="submit" class="primary edit-save" :disabled="!text.trim() || chat.busy || saving">{{ t('Save') }}</button>
      </div>
    </form>
    <div v-for="(e, i) in turn.errors" :key="`e${i}`" class="err">{{ e }}</div>
    <div v-if="turn.done && (turn.answer || rounds || stored) && !editing" class="turn-meta">
      <button v-if="turn.answer" type="button" class="icon-btn" :title="copied ? t('Copied') : t('Copy answer')" :aria-label="t('Copy answer')" @click="copy">
        <Icon :name="copied ? 'check' : 'copy'" size="1rem" />
      </button>
      <button v-if="turn.answer && session.can(FEATURE.READ_ALOUD) && (readAloud.status.available || readAloud.errorFor === turn.id)" type="button" class="icon-btn"
              :disabled="!readAloud.status.available" :aria-busy="readAloud.active === turn.id && readAloud.phase === 'loading'"
              :title="!readAloud.status.available ? readAloud.status.reason : readAloud.active === turn.id ? t('Stop reading') : (readAloud.status.reason || t('Read aloud'))"
              :aria-label="readAloud.active === turn.id ? t('Stop reading') : t('Read aloud')" @click="readAloud.toggle(turn.id, turn.answer)">
        <span v-if="readAloud.active === turn.id && readAloud.phase === 'loading'" class="read-spinner" aria-hidden="true" />
        <Icon v-else :name="readAloud.active === turn.id ? 'stopReading' : 'speaker'" size="1rem" />
      </button>
      <span v-if="readAloud.errorFor === turn.id && readAloud.error" role="status">{{ readAloud.error }}</span>
      <template v-if="stored">
        <button v-if="turn.answer" type="button" class="icon-btn" :title="t('Edit this answer in place')" :aria-label="t('Edit answer')"
                :disabled="chat.busy" @click="beginEdit"><Icon name="edit" size="1rem" /></button>
        <button type="button" class="icon-btn" :title="t('Fork: a new chat up to this answer, listed under this one')" :aria-label="t('Fork from this answer')"
                :disabled="chat.busy" @click="fork"><Icon name="fork" size="1rem" /></button>
        <button type="button" class="icon-btn" :title="t('Delete this answer and everything after it')" :aria-label="t('Delete answer')"
                :disabled="chat.busy" @click="remove"><Icon name="trash" size="1rem" /></button>
      </template>
      <UsageLine v-if="rounds" :raws="turn.usage" :label="rounds > 1 ? t('{count} rounds', { count: rounds }) : undefined" />
    </div>
  </div>
</template>
