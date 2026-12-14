<script setup lang="ts">
/**
 * Admin Deep Research settings: search provider (TinyFish default, Tavily) and
 * write-only API keys handled like other secrets. Role permissions and budgets
 * live under People & roles.
 */
import { computed } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import { RESEARCH_PROVIDERS } from './draft.ts';
import { useSettingsDraft } from './draft_store.ts';
import SettingsHead from './SettingsHead.vue';
import SaveBar from './SaveBar.vue';

const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked } = store;

const keyPlaceholder = (hasKey: boolean | undefined, hint: string | null | undefined) =>
  hasKey ? (hint ? `Set (${hint}); blank keeps it` : 'Set; blank keeps it') : 'Not set';

const { isOpen } = usePanel(PANEL.RESEARCH, {
  onOpen: store.open,
  onClose: ({ swapping }) => { if (!swapping) useChat().focusTick++; },
  canClose: store.canClose
});
</script>

<template>
  <section :id="PANEL.RESEARCH" class="set-panel" :class="{ open: isOpen }" aria-label="Deep Research">
    <SettingsHead title="Deep Research" />
    <div v-if="draft" class="settings-content">
      <section class="set-group">
        <header>
          <h3>Web search</h3>
          <p>Choose which search provider Deep Research uses and configure its API key.</p>
        </header>
        <div class="set-grid">
          <div>
            <label for="researchSearchProvider">Search provider</label>
            <select id="researchSearchProvider" v-model="draft.form.researchSearchProvider" :disabled="locked('researchSearchProvider')">
              <option v-for="[v, label] in RESEARCH_PROVIDERS" :key="v" :value="v">{{ label }}</option>
            </select>
            <small>TinyFish is the default provider.</small>
          </div>
          <div>
            <label for="tinyfishApiKey">TinyFish API key</label>
            <input id="tinyfishApiKey" v-model="draft.form.tinyfishApiKey" type="password" autocomplete="new-password"
                   :disabled="locked('tinyfishApiKey') || draft.form.clearTinyfishApiKey === 'true'"
                   :placeholder="keyPlaceholder(store.cfg?.hasTinyfishApiKey, store.cfg?.tinyfishKeyHint)">
            <small>Write-only; blank keeps the saved value.</small>
          </div>
          <div v-if="store.cfg?.hasTinyfishApiKey">
            <label for="clearTinyfishApiKey">Remove TinyFish API key</label>
            <input id="clearTinyfishApiKey" v-model="draft.form.clearTinyfishApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('tinyfishApiKey')">
            <small>Remove it when changes are saved.</small>
          </div>
          <div>
            <label for="tavilyApiKey">Tavily API key</label>
            <input id="tavilyApiKey" v-model="draft.form.tavilyApiKey" type="password" autocomplete="new-password"
                   :disabled="locked('tavilyApiKey') || draft.form.clearTavilyApiKey === 'true'"
                   :placeholder="keyPlaceholder(store.cfg?.hasTavilyApiKey, store.cfg?.tavilyKeyHint)">
            <small>Write-only; blank keeps the saved value.</small>
          </div>
          <div v-if="store.cfg?.hasTavilyApiKey">
            <label for="clearTavilyApiKey">Remove Tavily API key</label>
            <input id="clearTavilyApiKey" v-model="draft.form.clearTavilyApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('tavilyApiKey')">
            <small>Remove it when changes are saved.</small>
          </div>
        </div>
      </section>
    </div>
    <SaveBar />
  </section>
</template>
