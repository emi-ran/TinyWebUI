<script setup lang="ts">
/**
 * One Deep Research run inside the chat transcript: plan approval, compact
 * running status, completed report card, and interrupted / stopped / failed states.
 */
import { computed, ref } from 'vue';
import type { ResearchRun } from '../../../../shared/research.ts';
import {
  formatDuration,
  formatMinutes,
  formatProgressDetail,
  isActiveStatus,
  LIMIT_LABEL,
  providerWarningFor,
  reportToMarkdown,
  STATUS_LABEL
} from '../../core/research.ts';
import { PANEL, usePanels } from '../../stores/panels.ts';
import { useResearch } from '../../stores/research.ts';
import { useSession } from '../../stores/session.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ run: ResearchRun }>();
const research = useResearch();
const session = useSession();
const panels = usePanels();

const confirmStop = ref(false);
const copied = ref(false);

const active = computed(() => isActiveStatus(props.run.status));
const busy = computed(() => Boolean(research.busyRunIds[props.run.id]));
const latestPlan = computed(() => props.run.plans.at(-1) ?? null);
const latestReport = computed(() => props.run.reports.at(-1) ?? null);
const latestEvent = computed(() => props.run.events.at(-1) ?? null);
const latestDetail = computed(() => formatProgressDetail(latestEvent.value?.detail));
const providerWarning = computed(() => providerWarningFor(props.run));
const isEditing = computed(() => research.editingRunId === props.run.id);
const canWriteFromExisting = computed(() =>
  (props.run.sources.length > 0 || props.run.evidence.length > 0) &&
  (props.run.status === 'interrupted' || props.run.status === 'stopped' || props.run.status === 'failed')
);
const limitReason = computed(() => {
  const code = latestReport.value?.limit ?? props.run.limit;
  return code ? LIMIT_LABEL[code] : '';
});
const elapsedLabel = computed(() => formatDuration(research.elapsedMs(props.run)));
const modeLabel = computed(() => (props.run.mode === 'deep' ? t('Deep') : t('Standard')));

async function copyReport() {
  const report = latestReport.value;
  if (!report) return;
  try {
    await navigator.clipboard.writeText(reportToMarkdown(report, props.run.sources));
    copied.value = true;
    window.setTimeout(() => { copied.value = false; }, 1800);
  } catch { /* clipboard unavailable */ }
}

function doStop() {
  confirmStop.value = false;
  void research.stopRun(props.run.id);
}
</script>

<template>
  <article class="res-card" :class="[`is-${run.status}`, { 'is-editing': isEditing }]">
    <!-- Planning -->
    <template v-if="run.status === 'planning'">
      <header class="res-card-head">
        <span class="res-dot" aria-hidden="true" />
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta">{{ t('Drafting research plan · {mode} · {elapsed}', { mode: modeLabel, elapsed: elapsedLabel }) }}</p>
        </div>
        <button type="button" class="res-btn-quiet" :disabled="busy" @click="confirmStop = true">{{ t('Stop') }}</button>
      </header>
    </template>

    <!-- Plan ready (waits indefinitely; no countdown) -->
    <template v-else-if="run.status === 'awaiting_start' && latestPlan">
      <header class="res-card-head">
        <span class="res-card-icon" aria-hidden="true"><Icon name="research" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta">
            <span>{{ t('Research plan') }}</span>
            <span v-if="latestPlan.version > 1"> · v{{ latestPlan.version }}</span>
            <span> · {{ modeLabel }}</span>
          </p>
        </div>
      </header>

      <div class="res-plan-body">
        <div v-if="latestPlan.questions.length" class="res-plan-block">
          <div class="res-label">{{ t('Sub-questions') }}</div>
          <ul class="res-plan-list">
            <li v-for="(q, i) in latestPlan.questions" :key="i">{{ q }}</li>
          </ul>
        </div>

        <div v-if="latestPlan.counterQuery" class="res-plan-block">
          <div class="res-label">{{ t('Counter-evidence check') }}</div>
          <p class="res-plan-counter">{{ latestPlan.counterQuery }}</p>
        </div>

        <div v-if="latestPlan.sourceTypes.length" class="res-plan-block">
          <div class="res-label">{{ t('Source types') }}</div>
          <div class="res-tags">
            <span v-for="(s, i) in latestPlan.sourceTypes" :key="i" class="res-tag">{{ s }}</span>
          </div>
        </div>

        <div class="res-plan-limits">
          <span>{{ t('About {target}', { target: formatMinutes(run.limits.targetMs) }) }}</span>
          <span v-if="run.models?.asked">{{ run.models.asked }}</span>
          <span>{{ t('Up to {count} searches', { count: run.limits.searches }) }}</span>
          <span>{{ t('Up to {count} pages', { count: run.limits.pages }) }}</span>
        </div>
      </div>

      <div class="res-card-actions">
        <button type="button" class="primary" :disabled="busy" @click="research.startRun(run.id)">{{ t('Start') }}</button>
        <button type="button" :disabled="busy" :aria-pressed="isEditing" @click="isEditing ? research.cancelEdit() : research.beginEdit(run.id)">
          {{ isEditing ? t('Cancel edit') : t('Edit') }}
        </button>
      </div>
    </template>

    <!-- Running (compact status card that opens progress panel) -->
    <template v-else-if="active">
      <div class="res-card-head">
        <span class="res-dot" aria-hidden="true" />
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta">
            <span>{{ STATUS_LABEL[run.status] }}</span>
            <span> · {{ elapsedLabel }}</span>
            <span> · {{ run.sources.length === 1 ? t('{count} source read', { count: run.sources.length }) : t('{count} sources read', { count: run.sources.length }) }}</span>
          </p>
          <p v-if="latestDetail" class="res-detail">{{ latestDetail }}</p>
        </div>
      </div>
      <div v-if="providerWarning" class="res-banner" role="alert">
        <p>{{ providerWarning.message }}</p>
        <div v-if="session.me.isAdmin" class="res-card-actions">
          <button type="button" @click="panels.openPanel(PANEL.RESEARCH)">{{ t('Open Deep Research settings') }}</button>
        </div>
      </div>
      <div class="res-card-actions">
        <button type="button" class="primary" @click="research.openPanel(run.id, 'progress')">{{ t('View progress') }}</button>
        <button type="button" :disabled="busy" @click="confirmStop = true">{{ t('Stop') }}</button>
      </div>
    </template>

    <!-- Interrupted after server restart -->
    <template v-else-if="run.status === 'interrupted'">
      <header class="res-card-head">
        <span class="res-card-icon is-warn" aria-hidden="true"><Icon name="alert" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta">{{ run.sources.length === 1 ? t('Research interrupted · {count} source collected', { count: run.sources.length }) : t('Research interrupted · {count} sources collected', { count: run.sources.length }) }}</p>
        </div>
      </header>
      <div class="res-card-actions">
        <button type="button" class="primary" :disabled="busy" @click="research.resumeRun(run.id)">{{ t('Continue research') }}</button>
        <button v-if="canWriteFromExisting" type="button" :disabled="busy" @click="research.writeRun(run.id)">{{ t('Write from what we have') }}</button>
        <button type="button" @click="research.openPanel(run.id, latestReport ? 'report' : 'progress')">
          {{ latestReport ? t('Open report') : t('View trace') }}
        </button>
      </div>
    </template>

    <!-- Stopped -->
    <template v-else-if="run.status === 'stopped'">
      <header class="res-card-head">
        <span class="res-card-icon" aria-hidden="true"><Icon name="stop" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta">
            <span>{{ t('Stopped') }}</span>
            <span> · {{ formatDuration(run.counters.elapsedMs) }}</span>
            <span> · {{ run.sources.length === 1 ? t('{count} source', { count: run.sources.length }) : t('{count} sources', { count: run.sources.length }) }}</span>
          </p>
        </div>
      </header>
      <div class="res-card-actions">
        <button v-if="latestReport" type="button" class="primary" @click="research.openPanel(run.id, 'report')">{{ t('Open report') }}</button>
        <button type="button" :class="{ primary: !latestReport }" :disabled="busy" @click="research.resumeRun(run.id)">{{ t('Continue research') }}</button>
        <button v-if="canWriteFromExisting && !latestReport" type="button" :disabled="busy" @click="research.writeRun(run.id)">{{ t('Write from what we have') }}</button>
        <button v-if="!latestReport" type="button" @click="research.openPanel(run.id, 'progress')">{{ t('View trace') }}</button>
      </div>
    </template>

    <!-- Failed with retry -->
    <template v-else-if="run.status === 'failed'">
      <header class="res-card-head">
        <span class="res-card-icon is-err" aria-hidden="true"><Icon name="alert" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ run.question }}</h3>
          <p class="res-meta is-err">{{ run.error || t('Research failed.') }}</p>
        </div>
      </header>
      <div class="res-card-actions">
        <button type="button" class="primary" :disabled="busy" @click="research.retryRun(run.id)">{{ t('Retry') }}</button>
        <button v-if="canWriteFromExisting" type="button" :disabled="busy" @click="research.writeRun(run.id)">{{ t('Write from what we have') }}</button>
        <button v-if="run.events.length || run.sources.length" type="button" @click="research.openPanel(run.id, 'progress')">{{ t('View trace') }}</button>
      </div>
    </template>

    <!-- Completed (Report card) -->
    <template v-else>
      <header class="res-card-head">
        <span class="res-card-icon" aria-hidden="true"><Icon name="doc" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ latestReport?.question || run.question }}</h3>
          <p class="res-meta">
            <span>{{ latestReport?.notFound ? t('No definitive answer found') : t('Report ready') }}</span>
            <span v-if="run.reports.length > 1"> · v{{ latestReport?.version }}</span>
            <span v-if="latestReport"> · {{ formatDuration(latestReport.counters.elapsedMs) }}</span>
            <span v-if="latestReport"> · {{ latestReport.usedSourceIds.length === 1 ? t('{count} source', { count: latestReport.usedSourceIds.length }) : t('{count} sources', { count: latestReport.usedSourceIds.length }) }}</span>
          </p>
          <p v-if="limitReason" class="res-notice">{{ limitReason }}</p>
        </div>
      </header>
      <div v-if="providerWarning" class="res-banner" role="alert">
        <p>{{ providerWarning.message }}</p>
        <div v-if="session.me.isAdmin" class="res-card-actions">
          <button type="button" @click="panels.openPanel(PANEL.RESEARCH)">{{ t('Open Deep Research settings') }}</button>
        </div>
      </div>
      <div class="res-card-actions">
        <button type="button" class="primary" @click="research.openPanel(run.id, 'report')">{{ t('Open report') }}</button>
        <button v-if="latestReport" type="button" @click="copyReport">{{ copied ? t('Copied') : t('Copy Markdown') }}</button>
        <button type="button" @click="research.beginFollowUp(run.id)">{{ t('Follow up') }}</button>
        <button type="button" class="res-btn-quiet" @click="research.openPanel(run.id, 'progress')">{{ t('Trace') }}</button>
      </div>
    </template>

    <Modal v-if="confirmStop" :labelledby="`stop-res-${run.id}`" :title="t('Stop research?')"
           :subtitle="t('Sources and evidence collected so far will be kept.')" icon="stop" @close="confirmStop = false">
      <div class="dialog-actions">
        <button type="button" @click="confirmStop = false">{{ t('Cancel') }}</button>
        <button type="button" class="primary" :disabled="busy" @click="doStop">{{ t('Stop research') }}</button>
      </div>
    </Modal>
  </article>
</template>
