<script setup lang="ts">
/**
 * Live progress and research trace view: counters (no fake percentage bar),
 * real events grouped by sub-question/task, general events, and visited sites.
 */
import { computed } from 'vue';
import type { ResearchProgress, ResearchRun, ResearchTask } from '../../../../shared/research.ts';
import {
  formatDuration,
  formatProgressDetail,
  formatTime,
  hostOf,
  isActiveStatus,
  LIMIT_LABEL,
  providerWarningFor,
  safeHttpUrl,
  STATUS_LABEL
} from '../../core/research.ts';
import { PANEL, usePanels } from '../../stores/panels.ts';
import { useResearch } from '../../stores/research.ts';
import { useSession } from '../../stores/session.ts';
import { useUi } from '../../stores/ui.ts';
import Icon from '../../ui/Icon.vue';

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

const TASK_STATUS: Record<ResearchTask['status'], string> = {
  pending: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed'
};

const STEP_LABEL: Record<ResearchProgress['step'], string> = {
  status: 'Status',
  search: 'Search',
  read: 'Read',
  evidence: 'Evidence',
  warning: 'Warning',
  limit: 'Limit'
};

const eventsByTask = computed(() => {
  const map = new Map<string, ResearchProgress[]>();
  for (const ev of props.run.events) {
    if (!ev.taskId) continue;
    const list = map.get(ev.taskId) ?? [];
    list.push(ev);
    map.set(ev.taskId, list);
  }
  return map;
});

const generalEvents = computed(() => props.run.events.filter((ev) => !ev.taskId));
const taskIds = computed(() => new Set(props.run.tasks.map((t) => t.id)));
const orphanTaskEvents = computed(() =>
  props.run.events.filter((ev) => ev.taskId && !taskIds.value.has(ev.taskId))
);
const timelineEvents = computed(() => [...generalEvents.value, ...orphanTaskEvents.value].sort((a, b) => a.seq - b.seq));
</script>

<template>
  <div class="res-progress">
    <!-- Status & live counters -->
    <section class="res-section">
      <div class="res-status-row">
        <span v-if="active" class="res-dot" aria-hidden="true" />
        <strong>{{ STATUS_LABEL[run.status] }}</strong>
        <span class="res-mode-pill">{{ run.mode === 'deep' ? 'Deep' : 'Standard' }}</span>
        <span v-if="run.limit" class="res-limit-pill">{{ LIMIT_LABEL[run.limit] }}</span>
      </div>

      <div class="res-counters">
        <div class="res-counter">
          <span class="res-counter-val">{{ elapsed }}</span>
          <span class="res-counter-lbl">Elapsed</span>
        </div>
        <div class="res-counter">
          <span class="res-counter-val">{{ run.counters.searches }} / {{ run.limits.searches }}</span>
          <span class="res-counter-lbl">Searches</span>
        </div>
        <div class="res-counter">
          <span class="res-counter-val">{{ run.counters.pages }} / {{ run.limits.pages }}</span>
          <span class="res-counter-lbl">Pages read</span>
        </div>
        <div class="res-counter">
          <span class="res-counter-val">{{ run.sources.length }}</span>
          <span class="res-counter-lbl">Sources</span>
        </div>
        <div class="res-counter">
          <span class="res-counter-val">{{ run.evidence.length }}</span>
          <span class="res-counter-lbl">Evidence</span>
        </div>
      </div>

      <!-- Provider configuration warning -->
      <div v-if="providerWarning" class="res-banner" role="alert">
        <p>{{ providerWarning.message }}</p>
        <div v-if="session.me.isAdmin" class="res-card-actions">
          <button type="button" @click="openResearchSettings">Open Deep Research settings</button>
        </div>
      </div>

      <!-- Recovery / error actions inside panel -->
      <div v-if="run.status === 'interrupted' || run.status === 'stopped' || run.status === 'failed'" class="res-banner" :class="{ 'is-err': run.status === 'failed' }">
        <p v-if="run.status === 'interrupted'">Research was interrupted. Collected findings are preserved.</p>
        <p v-else-if="run.status === 'stopped'">Research was stopped.</p>
        <p v-else>{{ run.error || 'Research failed.' }}</p>
        <div class="res-card-actions">
          <button v-if="run.status === 'failed'" type="button" class="primary" :disabled="busy" @click="research.retryRun(run.id)">Retry</button>
          <button v-else type="button" class="primary" :disabled="busy" @click="research.resumeRun(run.id)">Continue research</button>
          <button v-if="canWrite" type="button" :disabled="busy" @click="research.writeRun(run.id)">Write from what we have</button>
        </div>
      </div>
    </section>

    <!-- Sub-questions / tasks grouped with their real events -->
    <section v-if="run.tasks.length" class="res-section">
      <h3 class="res-section-title">Sub-questions</h3>
      <div class="res-task-list">
        <div v-for="task in run.tasks" :key="task.id" class="res-task" :class="`is-${task.status}`">
          <div class="res-task-head">
            <span v-if="task.status === 'running'" class="res-dot" aria-hidden="true" />
            <Icon v-else-if="task.status === 'done'" name="check" size=".9rem" />
            <Icon v-else-if="task.status === 'failed'" name="alert" size=".9rem" />
            <Icon v-else name="todo" size=".9rem" />
            <span class="res-task-query">{{ task.query }}</span>
          </div>
          <div class="res-task-meta">
            <span>{{ task.provider === 'scholar' ? 'Academic' : 'Web' }}</span>
            <span v-if="task.counter">Counter-evidence</span>
            <span>{{ TASK_STATUS[task.status] }}</span>
            <span v-if="task.evidenceIds.length">{{ task.evidenceIds.length }} evidence</span>
          </div>
          <ul v-if="eventsByTask.get(task.id)?.length" class="res-events">
            <li v-for="ev in eventsByTask.get(task.id)" :key="ev.seq" class="res-event-row" :class="`step-${ev.step}`">
              <span class="res-ev-step">{{ STEP_LABEL[ev.step] }}</span>
              <span class="res-ev-detail">{{ formatProgressDetail(ev.detail) || STATUS_LABEL[ev.status] }}</span>
              <span class="res-ev-time">{{ formatTime(ev.at) }}</span>
            </li>
          </ul>
        </div>
      </div>
    </section>

    <!-- General timeline events -->
    <section v-if="timelineEvents.length" class="res-section">
      <h3 class="res-section-title">Activity log</h3>
      <ul class="res-events">
        <li v-for="ev in timelineEvents" :key="ev.seq" class="res-event-row" :class="`step-${ev.step}`">
          <span class="res-ev-step">{{ STEP_LABEL[ev.step] }}</span>
          <span class="res-ev-detail">{{ formatProgressDetail(ev.detail) || STATUS_LABEL[ev.status] }}</span>
          <span class="res-ev-time">{{ formatTime(ev.at) }}</span>
        </li>
      </ul>
    </section>

    <!-- Visited sites -->
    <section v-if="run.sources.length" class="res-section">
      <h3 class="res-section-title">Visited sites ({{ run.sources.length }})</h3>
      <ul class="res-source-list">
        <li v-for="src in run.sources" :key="src.id" class="res-source-row">
          <div class="res-source-main">
            <a v-if="safeHttpUrl(src.url)" :href="safeHttpUrl(src.url)!" target="_blank" rel="noopener noreferrer" class="res-source-link">
              <span>{{ src.title || hostOf(src.url) || src.url }}</span>
              <Icon name="external" size=".85rem" />
            </a>
            <span v-else class="res-source-title">{{ src.title || src.url }}</span>
            <div class="res-source-meta">
              <span v-if="src.venue || hostOf(src.url)">{{ src.venue || hostOf(src.url) }}</span>
              <span v-if="src.publishedAt">{{ src.publishedAt }}</span>
              <span v-if="src.primary" class="res-badge">Primary source</span>
              <span v-if="src.abstractOnly" class="res-badge">Abstract only</span>
              <span v-if="src.isPreprint" class="res-badge">Preprint</span>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
