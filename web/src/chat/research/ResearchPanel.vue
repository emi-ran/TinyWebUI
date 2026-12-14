<script setup lang="ts">
/**
 * Deep Research inspection panel: docked on the right side on desktop (same
 * shell slot as FileViewer), full screen modal on phone with safe areas and
 * Android back support.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { isActiveStatus } from '../../core/research.ts';
import { useResearch } from '../../stores/research.ts';
import { useUi } from '../../stores/ui.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import ResearchProgressView from './ResearchProgressView.vue';
import ResearchReportView from './ResearchReportView.vue';
import { t } from '../../i18n/i18n.ts';

const research = useResearch();
const ui = useUi();

const confirmStop = ref(false);
const run = computed(() => research.activeRun);
const docked = computed(() => !ui.narrow && research.docked);
const active = computed(() => Boolean(run.value && isActiveStatus(run.value.status)));
const hasReport = computed(() => Boolean(run.value && run.value.reports.length > 0));
const busy = computed(() => Boolean(run.value && research.busyRunIds[run.value.id]));

function dismiss() {
  if (confirmStop.value) { confirmStop.value = false; return; }
  research.closePanel();
}

function doStop() {
  const id = run.value?.id;
  confirmStop.value = false;
  if (id) void research.stopRun(id);
}

// On phone, Android Back fires popstate or dialog cancel; close the panel cleanly.
let pushedState = false;
function onPopState() {
  if (pushedState && research.activeRunId) {
    pushedState = false;
    research.closePanel();
  }
}

onMounted(() => {
  if (ui.narrow) {
    history.pushState({ ...(history.state || {}), researchPanel: true }, '');
    pushedState = true;
    addEventListener('popstate', onPopState);
  }
});

onBeforeUnmount(() => {
  removeEventListener('popstate', onPopState);
  if (pushedState && history.state?.researchPanel) {
    pushedState = false;
    history.back();
  }
});
</script>

<template>
  <component :is="docked ? 'aside' : Modal" v-if="run" labelledby="researchPanelTitle"
             :aria-labelledby="docked ? 'researchPanelTitle' : undefined"
             :class="docked ? 'source-pane res-pane' : 'viewer res-pane'"
             @close="dismiss" @keydown.esc.stop.prevent="dismiss">
    <div class="viewer-frame res-frame">
      <header class="viewer-head res-pane-head">
        <Icon name="research" />
        <h2 id="researchPanelTitle" :title="run.question">{{ t('Deep Research') }}</h2>
        <div v-if="hasReport" class="viewer-switch" role="group" :aria-label="t('Research view')">
          <button type="button" :aria-pressed="research.panelTab === 'report'" @click="research.panelTab = 'report'">{{ t('Report') }}</button>
          <button type="button" :aria-pressed="research.panelTab === 'progress'" @click="research.panelTab = 'progress'">{{ t('Trace') }}</button>
        </div>
        <button v-if="active" type="button" class="res-head-stop" :disabled="busy" @click="confirmStop = true">{{ t('Stop') }}</button>
        <button type="button" class="icon-btn" :aria-label="t('Close research panel')" :title="t('Close (Esc)')" @click="dismiss">
          <Icon name="x" />
        </button>
      </header>

      <div class="viewer-body res-pane-body">
        <ResearchReportView v-if="research.panelTab === 'report' && hasReport" :run="run" />
        <ResearchProgressView v-else :run="run" />
      </div>
    </div>

    <Modal v-if="confirmStop" labelledby="stop-res-panel" :title="t('Stop research?')"
           :subtitle="t('Sources and evidence collected so far will be kept.')" icon="stop" @close="confirmStop = false">
      <div class="dialog-actions">
        <button type="button" @click="confirmStop = false">{{ t('Cancel') }}</button>
        <button type="button" class="primary" :disabled="busy" @click="doStop">{{ t('Stop research') }}</button>
      </div>
    </Modal>
  </component>
</template>
