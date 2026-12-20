<script setup lang="ts">
/**
 * Settings as one dialog: a rail of sections, grouped into what is yours and
 * what runs the place, beside whichever is open. The sections are the panels:
 * each one's code is fetched the first time it is opened, then it stays
 * mounted (see LAZY in lazy.ts); the dialog follows the panels store, it never
 * decides on its own.
 */
import { onMounted, ref, watch } from 'vue';
import { t } from '../i18n/i18n.ts';
import { usePanels, inSettings, type PanelName } from '../stores/panels.ts';
import { useAdmin } from '../stores/admin.ts';
import { useFeedback } from '../stores/feedback.ts';
import { PANEL } from '../stores/panels.ts';
import Icon from '../ui/Icon.vue';
import Select from '../ui/Select.vue';
import { LAZY } from './lazy.ts';

const SECTIONS = [PANEL.ACCOUNT, PANEL.APPEARANCE, PANEL.AUTOMATIONS, PANEL.STATISTICS, PANEL.MEMORY, PANEL.DATA,
  PANEL.MODELS, PANEL.MODEL_DEFAULTS, PANEL.CHAT, PANEL.RESEARCH, PANEL.EMBEDDINGS, PANEL.STORAGE, PANEL.DOCUMENTS, PANEL.ADMIN, PANEL.FEEDBACK] as const;

const panels = usePanels();
const admin = useAdmin();
const feedback = useFeedback();
const el = ref<HTMLDialogElement>();

async function chooseSection(event: Event) {
  const select = event.target as HTMLSelectElement;
  const section = panels.sections.find(s => s.panel === select.value);
  if (section) await panels.openPanel(section.panel);
  // Unsaved edits can keep the previous panel open.
  select.value = panels.open ?? '';
}

// showModal would focus the first control, which then glows before anything is touched.
function show() { el.value?.showModal(); el.value?.focus(); }

function sync(open: PanelName | null) {
  const dlg = el.value;
  if (!dlg) return;
  if (inSettings(open) && !dlg.open) show();
  else if (!inSettings(open) && dlg.open) dlg.close();
}
watch(() => panels.open, sync);
onMounted(() => sync(panels.open));

// Escape reaches the page's own handler (panels.escape: back a page inside a
// section, else close), so the native cancel must not close it underneath.
function onCancel(e: Event) { e.preventDefault(); }
// The browser can still close it (a repeated Escape with no user activation in
// between): put the store in step, or reopen if a section kept unsaved edits.
function onClose() {
  if (!inSettings(panels.open)) return;
  if (!panels.closeAll()) show();
}
// A click that lands on the dialog itself is on the backdrop around the frame.
function onClick(e: MouseEvent) { if (e.target === el.value) panels.closeAll(); }
</script>

<template>
  <dialog id="settingsDialog" ref="el" tabindex="-1" aria-labelledby="settingsDialogTitle" @cancel="onCancel" @close="onClose" @click="onClick">
    <div class="settings-frame">
      <nav class="settings-rail" :aria-label="t('Settings sections')">
        <div class="settings-rail-head">
          <h2 id="settingsDialogTitle">{{ t('Settings') }}</h2>
          <Select class="settings-picker" :aria-label="t('Settings section')" :value="panels.open" @change="chooseSection">
            <optgroup v-for="g in panels.sectionGroups" :key="g.group" :label="g.title">
              <option v-for="s in g.items" :key="s.panel" :value="s.panel">{{ s.label }}{{ s.panel === PANEL.ADMIN && admin.waiting ? ` (${admin.waiting})` : '' }}{{ s.panel === PANEL.FEEDBACK && feedback.unread ? ` (${feedback.unread})` : '' }}</option>
            </optgroup>
          </Select>
        </div>
        <div class="settings-rail-items">
          <template v-for="g in panels.sectionGroups" :key="g.group">
            <div v-if="g.title" class="settings-rail-group" role="presentation">{{ g.title }}</div>
            <button v-for="s in g.items" :id="`toggle-${s.panel}`" :key="s.panel" class="nav-item" type="button"
                    :class="{ active: panels.open === s.panel }" :aria-current="panels.open === s.panel ? 'page' : undefined"
                    @click="panels.openPanel(s.panel)">
              <Icon :name="s.icon" /><span>{{ s.label }}</span>
              <span v-if="s.panel === PANEL.ADMIN && admin.waiting" class="adm-badge"
                    :title="t('{count} waiting for approval', { count: admin.waiting })">{{ admin.waiting }}</span>
              <span v-if="s.panel === PANEL.FEEDBACK && feedback.unread" class="adm-badge red"
                    :title="t('{count} unread', { count: feedback.unread })">{{ feedback.unread }}</span>
            </button>
          </template>
        </div>
      </nav>
      <div class="settings-body">
        <template v-for="name in SECTIONS" :key="name">
          <component :is="LAZY[name]" v-if="panels.seen.has(name)" />
        </template>
      </div>
      <!-- Where a dialog's close is looked for: its top-right corner, over the open section's header. -->
      <button class="icon-btn settings-close" type="button" :aria-label="t('Close settings')" :title="t('Close')" @click="panels.closeAll()">
        <Icon name="x" />
      </button>
    </div>
  </dialog>
</template>
