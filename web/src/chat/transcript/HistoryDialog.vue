<script setup lang="ts">
/**
 * Says what a change to the history will do before it is done: what goes,
 * what changes or what a fork copies, counted from the transcript. A fork
 * also asks whether the chat's artifacts (its documents and images) go along.
 */
import { computed, ref } from 'vue';
import { useChat, type HistoryAction } from '../../stores/chat.ts';
import { tally, type Tally } from '../../model/turn_model.ts';
import Modal from '../../ui/Modal.vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ action: HistoryAction }>();
const chat = useChat();
const withFiles = ref(true);

const countLabel = (count: number, one: string, many: string) => (count === 1 ? t(one, { count }) : t(many, { count }));
const items = computed(() => chat.model.items);
const at = computed(() => items.value.findIndex((it) => it.id === props.action.itemId));

/** "2 answers, 1 later question, 5 tool calls and 1 image". */
function list(counts: Tally, { laterQuestions = false } = {}) {
  const parts = [
    counts.questions ? (laterQuestions ? countLabel(counts.questions, '{count} later question', '{count} later questions') : countLabel(counts.questions, '{count} question', '{count} questions')) : '',
    counts.answers ? countLabel(counts.answers, '{count} answer', '{count} answers') : '',
    counts.toolCalls ? countLabel(counts.toolCalls, '{count} tool call', '{count} tool calls') : '',
    counts.images ? countLabel(counts.images, '{count} image', '{count} images') : ''
  ].filter(Boolean);
  return parts.length > 1 ? t('{head} and {tail}', { head: parts.slice(0, -1).join(', '), tail: parts.at(-1)! }) : parts[0] || t('nothing else');
}

const view = computed(() => {
  const a = props.action;
  const i = at.value;
  const after = (from: number) => tally(items.value.slice(from));
  switch (a.kind) {
    case 'edit-question':
    case 'retry': {
      const gone = after(i + 1);
      return {
        title: a.kind === 'retry' ? t('Ask this question again?') : t('Resubmit the edited question?'),
        lines: [
          a.kind === 'retry' ? t('The question is asked again and answered from scratch.') : t('Your edited question replaces this one and is answered again.'),
          t('This removes what came after it: {items}.', { items: list(gone, { laterQuestions: true }) }),
          ...(gone.documents ? [t("Attached documents stay in this chat's artifacts.")] : [])
        ],
        confirm: a.kind === 'retry' ? t('Ask again') : t('Resubmit'), icon: a.kind === 'retry' ? 'retry' : 'edit',
        danger: gone.answers + gone.questions > 0
      };
    }
    case 'delete-question': {
      const gone = after(i);
      return {
        title: t('Delete this question and everything after it?'),
        lines: [
          t('This removes {items}. The chat ends just before this question.', { items: list(gone) }),
          ...(gone.documents ? [t("Attached documents stay in this chat's artifacts.")] : []),
          t("This can't be undone.")
        ],
        confirm: t('Delete'), danger: true, icon: 'trash'
      };
    }
    case 'delete-answer': {
      const gone = after(i);
      return {
        title: t('Delete this answer and everything after it?'),
        lines: [
          t('This removes {items}. The question stays, so you can ask it again.', { items: list(gone) }),
          ...(gone.documents ? [t("Attached documents stay in this chat's artifacts.")] : []),
          t("This can't be undone.")
        ],
        confirm: t('Delete'), danger: true, icon: 'trash'
      };
    }
    case 'edit-answer':
      return {
        title: t('Save your edit of this answer?'),
        lines: [
          t('This changes 1 answer. Nothing runs again.'),
          t("From now on the model reads your version as what it said, in this chat's later questions.")
        ],
        confirm: t('Save'), danger: false, icon: 'edit'
      };
    case 'fork': {
      const copied = tally(items.value.slice(0, i + 1));
      return {
        title: t('Fork this chat here?'),
        lines: [
          a.at === 'question'
            ? t('A new chat is made with {items}, up to and including this question. It is listed under “{title}”, which stays as it is.', { items: list(copied), title: chat.model.chat.title })
            : t('A new chat is made with {items}, up to and including this answer. It is listed under “{title}”, which stays as it is.', { items: list(copied), title: chat.model.chat.title }),
          ...(a.at === 'question' ? [t('The question is left unanswered in the fork, to be asked again there.')] : [])
        ],
        confirm: t('Fork'), danger: false, icon: 'fork',
        files: copied.documents + copied.images ? { documents: copied.documents, images: copied.images } : null
      };
    }
  }
  return { title: '', lines: [], confirm: t('OK'), danger: false, icon: 'history' };
});
const files = computed(() => ('files' in view.value ? view.value.files : null));
const fileCount = computed(() => {
  const f = files.value;
  if (!f) return '';
  const parts = [
    f.documents ? countLabel(f.documents, '{count} document', '{count} documents') : '',
    f.images ? countLabel(f.images, '{count} image', '{count} images') : ''
  ].filter(Boolean);
  return parts.length > 1 ? t('{head} and {tail}', { head: parts[0], tail: parts[1] }) : parts[0] || '';
});
</script>

<template>
  <Modal id="historyDialog" labelledby="historyDialogTitle" :title="view.title" :icon="view.icon" :danger="view.danger" @close="chat.cancelAction()">
    <form id="historyForm" class="modal-body" @submit.prevent="chat.confirmAction({ withFiles: Boolean(files) && withFiles })">
      <p v-for="(line, i) in view.lines" :key="i">{{ line }}</p>
      <fieldset v-if="files" class="choice-list">
        <legend>{{ t('Its documents and images') }}</legend>
        <label class="choice">
          <input v-model="withFiles" type="radio" name="forkFiles" :value="true">
          <span><b>{{ t('Bring them along') }}</b><small>{{ t('{count} copied into the fork', { count: fileCount }) }}</small></span>
        </label>
        <label class="choice">
          <input v-model="withFiles" type="radio" name="forkFiles" :value="false">
          <span><b>{{ t('Leave them out') }}</b><small>{{ t("The fork keeps the questions' text, not their files") }}</small></span>
        </label>
      </fieldset>
      <div class="dialog-actions">
        <button type="button" @click="chat.cancelAction()">{{ t('Cancel') }}</button>
        <button type="submit" class="primary" :class="{ 'danger-solid': view.danger }">{{ view.confirm }}</button>
      </div>
    </form>
  </Modal>
</template>
