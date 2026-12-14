<script setup lang="ts">
/**
 * Live progress: the current stage, each question with what it has found, and
 * the sites read. The raw event log stays on the server.
 */
import { computed } from 'vue';
import type { ResearchRun, ResearchTask } from '../../../../shared/research.ts';
import {
  formatDuration,
  hostOf,
  isActiveStatus,
  providerWarningFor,
  safeHttpUrl,
  STATUS_LABEL
} from '../../core/research.ts';
import { PANEL, usePanels } from '../../stores/panels.ts';
import { useResearch } from '../../stores/research.ts';
import { useSession } from '../../stores/session.ts';
import { useUi } from '../../stores/ui.ts';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ run: ResearchRun }>();
const research = useResearch();
const session = useSession();
const panels = usePanels();
const ui = useUi();

const providerWarning = computed(() => providerWarningFor(props.run));
function openResearchSettings() {
  if (ui.narrow) research.closePanel();
  void panels.openPanel(PANEL.RESEARCH);
}

const active = computed(() => isActiveStatus(props.run.status));
const busy = computed(() => Boolean(research.busyRunIds[props.run.id]));
const elapsed = computed(() => formatDuration(research.elapsedMs(props.run)));
const canWrite = computed(() =>
  (props.run.sources.length > 0 || props.run.evidence.length > 0) &&
  (props.run.status === 'interrupted' || props.run.status === 'stopped' || props.run.status === 'failed')
);

const STAGES = [t('Researching'), t('Writing report'), t('Checking citations')];
const stage = computed(() => {
  if (props.run.status === 'completed') return STAGES.length;
  if (props.run.status === 'checking' || props.run.status === 'correcting') return 2;
  return props.run.phase === 'write' ? 1 : 0;
});

/** One row per thing being asked; web and academic passes of a question are the same row. */
const questions = computed(() => {
  const rows = new Map<string, { label: string; hint: string; tasks: ResearchTask[] }>();
  for (const task of props.run.tasks) {
    const counter = task.counter && !task.question;
    const label = counter ? t('Counter-evidence check') : task.question ?? task.query;
    const row = rows.get(label) ?? { label, hint: counter ? task.query : '', tasks: [] };
    row.tasks.push(task);
    rows.set(label, row);
  }
  return [...rows.values()].map((row) => {
    const found = row.tasks.reduce((sum, task) => sum + task.evidenceIds.length, 0);
    const state: ResearchTask['status'] = row.tasks.some((task) => task.status === 'running') ? 'running'
      : row.tasks.some((task) => task.status === 'pending') ? 'pending'
        : row.tasks.every((task) => task.status === 'failed') ? 'failed' : 'done';
    return { label: row.label, hint: row.hint, state, found };
  });
});
</script>

<template>
  <div class="res-progress">
    <section class="res-section">
      <div class="res-status-row">
        <span v-if="active" class="res-dot" aria-hidden="true" />
        <strong>{{ STATUS_LABEL[run.status] }}</strong>
        <span class="res-meta">{{ elapsed }}</span>
      </div>
      <ol class="res-steps">
        <li v-for="(name, i) in STAGES" :key="name" :class="{ done: i < stage, current: i === stage && active }">
          <span>{{ name }}</span>
        </li>
      </ol>
      <p class="res-meta">
        {{ run.sources.length === 1 ? t('{count} source', { count: run.sources.length }) : t('{count} sources', { count: run.sources.length }) }}
        · {{ t('Pages read: {count}', { count: run.counters.pages }) }}
      </p>

      <div v-if="providerWarning" class="res-banner" role="alert">
        <p>{{ providerWarning.message }}</p>
        <div v-if="session.me.isAdmin" class="res-card-actions">
          <button type="button" @click="openResearchSettings">{{ t('Open Deep Research settings') }}</button>
        </div>
      </div>

      <div v-if="run.status === 'interrupted' || run.status === 'stopped' || run.status === 'failed'" class="res-banner" :class="{ 'is-err': run.status === 'failed' }">
        <p v-if="run.status === 'interrupted'">{{ t('Research was interrupted. Collected findings are preserved.') }}</p>
        <p v-else-if="run.status === 'stopped'">{{ t('Research was stopped.') }}</p>
        <p v-else>{{ run.error || t('Research failed.') }}</p>
        <div class="res-card-actions">
          <button v-if="run.status === 'failed'" type="button" class="primary" :disabled="busy" @click="research.retryRun(run.id)">{{ t('Retry') }}</button>
          <button v-else type="button" class="primary" :disabled="busy" @click="research.resumeRun(run.id)">{{ t('Continue research') }}</button>
          <button v-if="canWrite" type="button" :disabled="busy" @click="research.writeRun(run.id)">{{ t('Write from what we have') }}</button>
        </div>
      </div>
    </section>

    <section v-if="questions.length" class="res-section">
      <h3 class="res-section-title">{{ t('Sub-questions') }}</h3>
      <ul class="res-questions">
        <li v-for="q in questions" :key="q.label" :class="`is-${q.state}`">
          <span class="res-q-mark" aria-hidden="true">
            <span v-if="q.state === 'running'" class="res-dot" />
            <Icon v-else-if="q.state === 'done'" name="check" size=".9rem" />
            <Icon v-else-if="q.state === 'failed'" name="alert" size=".9rem" />
          </span>
          <span class="res-q-text">
            <span>{{ q.label }}</span>
            <span v-if="q.hint" class="res-meta">{{ q.hint }}</span>
          </span>
          <span v-if="q.found" class="res-q-found">{{ t('{count} evidence', { count: q.found }) }}</span>
        </li>
      </ul>
    </section>

    <section v-if="run.sources.length" class="res-section">
      <h3 class="res-section-title">{{ t('Visited sites ({count})', { count: run.sources.length }) }}</h3>
      <ul class="res-source-list">
        <li v-for="src in run.sources" :key="src.id">
          <component :is="safeHttpUrl(src.url) ? 'a' : 'span'" class="res-src" :href="safeHttpUrl(src.url) ?? undefined"
                     target="_blank" rel="noopener noreferrer">
            <span class="res-src-body">
              <span class="res-src-title">{{ src.title || hostOf(src.url) || src.url }}</span>
              <span class="res-src-origin">{{ src.venue || hostOf(src.url) }}</span>
            </span>
          </component>
        </li>
      </ul>
    </section>
  </div>
</template>
