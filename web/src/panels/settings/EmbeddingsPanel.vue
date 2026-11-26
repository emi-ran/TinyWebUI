<script setup lang="ts">
import { computed } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import { useSettingsDraft } from './draft_store.ts';
import SettingsHead from './SettingsHead.vue';
import SaveBar from './SaveBar.vue';

const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked } = store;
const { isOpen } = usePanel(PANEL.EMBEDDINGS, {
  onOpen: store.open,
  onClose: ({ swapping }) => { if (!swapping) useChat().focusTick++; },
  canClose: store.canClose
});
</script>

<template>
  <section :id="PANEL.EMBEDDINGS" class="set-panel" :class="{ open: isOpen }" aria-label="Embeddings">
    <SettingsHead title="Embeddings" />
    <div v-if="draft" class="settings-content">
      <section class="set-group">
        <header><h3>Memory</h3><p>Memory can use keyword search without embeddings.</p></header>
        <div class="set-grid">
          <div><label for="memoryEnabled">Memory</label><select id="memoryEnabled" v-model="draft.form.memoryEnabled" :disabled="locked('memoryEnabled')"><option value="false">Off</option><option value="true">On</option></select><small>Allow people with the Memory feature to use and manage their own memories.</small></div>
        </div>
      </section>
      <section class="set-group">
        <header><h3>Embeddings</h3><p>Use an OpenAI-compatible embeddings provider. Changes apply when saved.</p></header>
        <p v-if="store.cfg?.retrievalStatus" role="status">{{ store.cfg.retrievalStatus }}</p>
        <div class="set-grid">
          <div><label for="embeddingBaseUrl">Endpoint</label><input id="embeddingBaseUrl" v-model="draft.form.embeddingBaseUrl" type="url" :disabled="locked('embeddingBaseUrl')" placeholder="https://…"><small>The provider's OpenAI-compatible base URL.</small></div>
          <div><label for="embeddingApiKey">API key</label><input id="embeddingApiKey" v-model="draft.form.embeddingApiKey" type="password" autocomplete="new-password" spellcheck="false" :disabled="locked('embeddingApiKey') || draft.form.clearEmbeddingApiKey === 'true'" :placeholder="store.cfg?.hasEmbeddingApiKey ? 'Set; blank keeps it' : 'Optional'"><small>Write-only. Environment references such as ${NAME} are supported.</small></div>
          <div v-if="store.cfg?.hasEmbeddingApiKey"><label for="clearEmbeddingApiKey">Remove API key</label><input id="clearEmbeddingApiKey" v-model="draft.form.clearEmbeddingApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('embeddingApiKey')"><small>Remove the saved key when changes are saved.</small></div>
          <div><label for="embeddingModel">Model</label><input id="embeddingModel" v-model="draft.form.embeddingModel" :disabled="locked('embeddingModel')"><small>The provider's embedding model ID.</small></div>
          <div><label for="embeddingDimensions">Dimensions</label><input id="embeddingDimensions" v-model="draft.form.embeddingDimensions" type="number" min="1" step="1" :disabled="locked('embeddingDimensions')" placeholder="Provider default"><small>Leave blank to use the provider default. Changing the endpoint, model or dimensions requires re-indexing.</small></div>
          <div><label for="embeddingSearch">Use for chat and document search</label><select id="embeddingSearch" v-model="draft.form.embeddingSearch" :disabled="locked('embeddingSearch')"><option value="false">Off</option><option value="true">On</option></select><small>Chat and document text and search queries are sent to the provider. A free tier may allow the provider to use this text.</small></div>
          <div><label for="embeddingMemory">Use embeddings for memory</label><select id="embeddingMemory" v-model="draft.form.embeddingMemory" :disabled="locked('embeddingMemory')"><option value="false">Off</option><option value="true">On</option></select><small>Memory text and recall queries are sent to the provider. A free tier may allow the provider to use this text.</small></div>
        </div>
      </section>
    </div>
    <SaveBar />
  </section>
</template>
