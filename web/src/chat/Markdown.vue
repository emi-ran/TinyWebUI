<script setup lang="ts">
/**
 * The one place model-written text becomes HTML. renderBlocks escapes
 * everything before it produces a tag (see core/md.ts and its tests), and a
 * test keeps v-html out of every other component.
 *
 * One element per top-level block, each rendered once: while an answer
 * streams only its last block changes, so a frame re-renders that block and
 * Vue leaves the DOM of the finished ones alone. The wrappers take no box of
 * their own (display: contents), so the blocks lay out as one flow.
 */
import { computed, ref, watch, watchEffect } from 'vue';
import { hasCachedMath, hasMath, hideIncompleteCitation, loadMath } from '../core/md.ts';
import { parseCitation } from '../../../shared/citation.ts';
import { useViewer } from '../stores/viewer.ts';
import { parseStudyBlocks, type StudyBlock as StudyPart } from '../core/study.ts';
import StudyBlock from './StudyBlock.vue';

const props = defineProps<{ text: string, streaming?: boolean, identity?: string, sentResults?: string[], queuedResults?: string[], interactive?: boolean, sendResult?: (text: string) => Promise<boolean> }>();
const emit = defineEmits<{ researchCite: [index: number, button: HTMLButtonElement] }>();
const cache = new Map<string, string>();
const viewer = useViewer();
const root = ref<HTMLElement>();
function openCitation(event: MouseEvent) {
  const rcite = (event.target as Element).closest<HTMLButtonElement>('button.rcite');
  if (rcite && root.value?.contains(rcite)) {
    const idx = Number(rcite.dataset.rcite);
    if (Number.isInteger(idx) && idx > 0) emit('researchCite', idx, rcite);
    return;
  }
  const button = (event.target as Element).closest<HTMLButtonElement>('button.citation');
  if (!button || !root.value?.contains(button)) return;
  const cite = parseCitation(`cite:${button.dataset.citeKind}/${button.dataset.citeId}#page=${button.dataset.citePage}`);
  if (!cite) return;
  const main = button.closest('main');
  const room = (main?.getBoundingClientRect().width ?? 0) + (viewer.docked ? document.querySelector('.source-pane')?.getBoundingClientRect().width ?? 0 : 0);
  viewer.showCitation(cite, room >= 864, button);
}
watchEffect(() => {
  const current = viewer.current, page = viewer.page;
  void props.text;
  queueMicrotask(() => root.value?.querySelectorAll<HTMLButtonElement>('button.citation').forEach(button => {
    const kind = current?.kind === 'pdf' ? 'file' : current?.kind;
    button.classList.toggle('is-open', !!current && 'id' in current && button.dataset.citeKind === kind && button.dataset.citeId === current.id && Number(button.dataset.citePage) === page);
  }));
});
const mathVersion = ref(0);
let mathRequested = false;
function studyHasMath(parts: StudyPart[]): boolean {
  return parts.some((part) => part.type === 'cards' ? part.cards.some((card) => hasMath(card.body))
    : part.type === 'quiz' ? [part.quiz.title || '', ...part.quiz.questions.flatMap((q) => [q.question, ...q.options, q.explanation || ''])].some(hasMath)
      : part.type === 'quote' ? studyHasMath(part.blocks)
        : part.type === 'list' ? part.items.some(studyHasMath) : false);
}
watch(() => props.text, (text) => {
  if (mathRequested || !/[$\\]/.test(text)) return;
  const studyMath = /cards|quiz/.test(text) && studyHasMath(parseStudyBlocks(text, cache));
  if (hasCachedMath(text, cache) || studyMath) {
    mathRequested = true;
    loadMath().then(() => { cache.clear(); mathVersion.value++; }).catch(() => {});
  }
}, { immediate: true });
const parts = computed(() => {
  void mathVersion.value;
  const text = props.streaming ? hideIncompleteCitation(props.text) : props.text;
  return parseStudyBlocks(text, cache, props.streaming).map((part) => ({ part, html: part.type === 'markdown' ? part.html : '' }));
});
</script>

<template>
  <div ref="root" class="md" @click="openCitation">
    <template v-for="({ part, html }, i) in parts" :key="i">
      <div v-if="part.type === 'markdown'" class="md-part" v-html="html" />
      <StudyBlock v-else :block="part" :identity="identity ? `${identity}:${i}` : undefined" :sent-results="sentResults" :queued-results="queuedResults" :interactive="interactive" :send-result="sendResult">
        <template #markup="{ html }"><div class="md-part" v-html="html" /></template>
        <template #card-body="{ html }"><span v-html="html" /></template>
      </StudyBlock>
    </template>
  </div>
</template>
