<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { StudyBlock } from '../core/study.ts';
import { renderInlineMath } from '../core/md.ts';
import { useViewer } from '../stores/viewer.ts';
import Icon from '../ui/Icon.vue';
import { t } from '../i18n/i18n.ts';
import { findStudyResult, studyQuizKey, writeStudyResult } from '../../../shared/study_results.ts';

const props = withDefaults(defineProps<{
  block: StudyBlock;
  identity?: string;
  sentResults?: string[];
  queuedResults?: string[];
  interactive?: boolean;
  sendResult?: (text: string) => Promise<boolean>;
}>(), { identity: '', sentResults: () => [], queuedResults: () => [], interactive: false });
defineSlots<{ markup(props: { html: string }): unknown; 'card-body'(props: { html: string }): unknown }>();
const viewer = useViewer();
const copied = ref(false);
const copyError = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;
async function copy(text: string) {
  copyError.value = false;
  try {
    if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(text);
    else {
      const input = document.createElement('textarea');
      input.value = text;
      input.setAttribute('readonly', '');
      input.className = 'study-copy-source';
      document.body.appendChild(input);
      input.select();
      const ok = document.execCommand('copy');
      input.remove();
      if (!ok) throw new Error('Copy failed');
    }
    copied.value = true;
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copied.value = false; }, 1400);
  } catch { copyError.value = true; }
}
const imageSrc = computed(() => props.block.type === 'svg' ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(props.block.text)}` : '');
function openImage() {
  if (props.block.type === 'svg') viewer.show([{ kind: 'image', name: props.block.title || t('Figure'), src: imageSrc.value }]);
}
const quiz = computed(() => props.block.type === 'quiz' ? props.block.quiz : null);
const quizKey = computed(() => quiz.value && props.identity ? studyQuizKey(props.identity, quiz.value) : '');
const storageKey = computed(() => `tinywebui:study:${quizKey.value}`);
const answers = ref<(number | null)[]>([]);
const sending = ref(false);
const sendError = ref(false);
const announcement = ref('');
const result = computed(() => quiz.value && quizKey.value ? findStudyResult(props.sentResults, props.queuedResults, quizKey.value, quiz.value) : null);
watch(() => result.value?.status, (status) => {
  if (status) announcement.value = status === 'queued' ? t('Results queued') : t('Results sent');
});
// Parsing a growing answer creates new quiz objects even when this block did
// not change. Only reload selections when the quiz's content actually does.
const quizContent = computed(() => JSON.stringify(quiz.value));
watch([quizContent, storageKey, result], () => {
  const q = quiz.value;
  if (!q) return;
  if (result.value) { answers.value = result.value.answers; return; }
  let saved: unknown;
  try { saved = props.identity ? JSON.parse(localStorage.getItem(storageKey.value) || 'null') : null; } catch { /* storage can be disabled */ }
  answers.value = q.questions.map((question, i) => Array.isArray(saved) && Number.isInteger(saved[i]) && saved[i] >= 0 && saved[i] < question.options.length ? saved[i] : null);
}, { immediate: true });
const answered = computed(() => answers.value.filter((n) => n !== null).length);
const score = computed(() => quiz.value?.questions.filter((q, i) => answers.value[i] === q.answer).length ?? 0);
function choose(i: number, option: number) {
  if (!props.interactive || answers.value[i] !== null || result.value) return;
  answers.value[i] = option;
  const correct = quiz.value?.questions[i].answer === option;
  if (answered.value === quiz.value?.questions.length) {
    announcement.value = correct
      ? t('Question {n}: Correct. Score: {score} of {total}.', { n: i + 1, score: score.value, total: quiz.value.questions.length })
      : t('Question {n}: Incorrect. Score: {score} of {total}.', { n: i + 1, score: score.value, total: quiz.value.questions.length });
  } else {
    announcement.value = correct ? t('Question {n}: Correct.', { n: i + 1 }) : t('Question {n}: Incorrect.', { n: i + 1 });
  }
  try { if (quizKey.value) localStorage.setItem(storageKey.value, JSON.stringify(answers.value)); } catch { /* storage can be disabled */ }
}
async function submit() {
  if (!quiz.value || !props.sendResult || result.value || sending.value || answered.value !== quiz.value.questions.length) return;
  sending.value = true; sendError.value = false;
  try {
    const ok = await props.sendResult(writeStudyResult(quizKey.value, quiz.value, answers.value as number[]));
    if (!ok) sendError.value = true;
  } catch { sendError.value = true; }
  finally { sending.value = false; }
}
</script>

<template>
  <slot v-if="block.type === 'markdown'" name="markup" :html="block.html" />
  <blockquote v-else-if="block.type === 'quote'">
    <StudyBlock v-for="(child, i) in block.blocks" :key="i" :block="child" :identity="identity ? `${identity}:${i}` : undefined" :sent-results="sentResults" :queued-results="queuedResults" :interactive="interactive" :send-result="sendResult">
      <template #markup="{ html }"><slot name="markup" :html="html" /></template>
      <template #card-body="{ html }"><slot name="card-body" :html="html" /></template>
    </StudyBlock>
  </blockquote>
  <component :is="block.ordered ? 'ol' : 'ul'" v-else-if="block.type === 'list'" :start="block.ordered ? block.start : undefined">
    <li v-for="(item, i) in block.items" :key="i">
      <StudyBlock v-for="(child, j) in item" :key="j" :block="child" :identity="identity ? `${identity}:${i}:${j}` : undefined" :sent-results="sentResults" :queued-results="queuedResults" :interactive="interactive" :send-result="sendResult">
        <template #markup="{ html }"><slot name="markup" :html="html" /></template>
        <template #card-body="{ html }"><slot name="card-body" :html="html" /></template>
      </StudyBlock>
    </li>
  </component>
  <div v-else-if="block.type === 'pending'" class="study-pending" role="status">{{ t('Preparing {kind}…', { kind: block.kind }) }}</div>
  <div v-else-if="block.type === 'code'" class="study-code">
    <div class="study-head"><span>{{ block.lang || 'text' }}</span><button type="button" @click="copy(block.text)"><Transition name="study-copy" mode="out-in"><Icon :key="copied ? 'check' : 'copy'" :name="copied ? 'check' : 'copy'" /></Transition> {{ copied ? t('Copied') : t('Copy') }}</button></div>
    <pre><code>{{ block.text }}</code></pre><div v-if="copyError" class="study-error" role="status">{{ t('Could not copy. Select the text and copy it.') }}</div>
  </div>
  <figure v-else-if="block.type === 'svg'" class="study-figure">
    <div class="study-image"><img :src="imageSrc" :alt="block.title || t('Figure')" /></div>
    <figcaption class="study-head"><span>{{ block.title || t('Figure') }}</span><button type="button" @click="openImage">{{ t('Open') }}</button></figcaption>
  </figure>
  <div v-else-if="block.type === 'cards'" class="study-cards">
    <article v-for="(card, i) in block.cards" :key="i" class="study-card"><h4><span>{{ card.label }}</span></h4><slot name="card-body" :html="renderInlineMath(card.body)">{{ card.body }}</slot></article>
  </div>
  <section v-else-if="block.type === 'quiz' && quiz" class="study-quiz" :aria-label="quiz.title || t('Quiz')">
    <header class="study-head"><strong><slot name="card-body" :html="renderInlineMath(quiz.title || t('Quiz'))">{{ quiz.title || t('Quiz') }}</slot></strong><span>{{ t('{answered} of {total} answered', { answered, total: quiz.questions.length }) }}</span></header>
    <span class="visually-hidden" role="status">{{ announcement }}</span>
    <div v-for="(question, i) in quiz.questions" :key="i" class="study-question">
      <strong>{{ i + 1 }}. <slot name="card-body" :html="renderInlineMath(question.question)">{{ question.question }}</slot></strong>
      <div class="study-options">
        <button v-for="(option, j) in question.options" :key="j" type="button" class="study-option" :class="{ correct: answers[i] !== null && j === question.answer, chosen: answers[i] === j }" :aria-disabled="!interactive || answers[i] !== null ? 'true' : undefined" @click="choose(i, j)">
          <span><slot name="card-body" :html="renderInlineMath(option)">{{ option }}</slot></span><span v-if="answers[i] !== null && (j === question.answer || j === answers[i])" class="study-option-status"><Icon :name="j === question.answer ? 'check' : 'x'" /> {{ j === question.answer ? (j === answers[i] ? t('Correct') : t('Correct answer')) : t('Your answer') }}</span>
        </button>
      </div>
      <div class="study-expand" :class="{ open: answers[i] !== null && !!question.explanation }"><div><p v-if="question.explanation"><slot name="card-body" :html="renderInlineMath(question.explanation)">{{ question.explanation }}</slot></p></div></div>
    </div>
    <div class="study-expand" :class="{ open: answered === quiz.questions.length }"><div><div v-if="answered === quiz.questions.length" class="study-score"><strong>{{ t('Score: {score} of {total}', { score, total: quiz.questions.length }) }}</strong><button v-if="interactive" type="button" class="primary" :disabled="!!result || sending || !sendResult" @click="submit">{{ result ? (result.status === 'queued' ? t('Results queued') : t('Results sent')) : sending ? t('Sending…') : (quiz.submitLabel || t('Send results')) }}</button><span v-if="sendError" class="study-error">{{ t('Could not send results.') }}</span></div></div></div>
  </section>
</template>


