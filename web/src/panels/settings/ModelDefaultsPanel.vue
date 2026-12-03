<script setup lang="ts">
/** Model defaults: the prompt, sampling, tool turns and caching every model inherits unless it sets its own. */
import { computed } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { useSession } from '../../stores/session.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import { CACHE_MODES, CACHE_TTLS, REASONING_REPLAY, IMAGE_SIZES, IMAGE_QUALITIES, IMAGE_BACKGROUNDS, IMAGE_DETAILS, IMAGE_FORMATS } from './draft.ts';
import { useSettingsDraft } from './draft_store.ts';
import SettingsHead from './SettingsHead.vue';
import SaveBar from './SaveBar.vue';

const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked, why } = store;
// Roles exist only with accounts; there, a role may set its own of these.
const session = useSession();

const { isOpen } = usePanel(PANEL.MODEL_DEFAULTS, {
  onOpen: store.open,
  onClose: ({ swapping }) => { if (!swapping) useChat().focusTick++; },
  canClose: store.canClose
});
</script>

<template>
  <section :id="PANEL.MODEL_DEFAULTS" class="set-panel" :class="{ open: isOpen }" aria-label="Model defaults">
    <SettingsHead title="Model defaults" />
    <div v-if="draft" class="settings-content">
      <section class="set-group">
        <header><h3>Prompt</h3><p>The system prompt sent at the start of every chat. A model can replace it with its own{{ session.personal ? ', and a role can replace both under People & roles' : '' }}.</p></header>
        <textarea id="systemPrompt" v-model="draft.form.systemPrompt" rows="10" aria-label="System prompt" :disabled="locked('systemPrompt')" :title="why('systemPrompt')" />
      </section>
      <section class="set-group">
        <header><h3>Generation</h3></header>
        <div class="set-grid">
          <div><label for="temperature">Temperature</label><input id="temperature" v-model="draft.form.temperature" type="number" step="0.1" min="0" max="2" placeholder="Provider default" :disabled="locked('temperature')"><small>0 to 2. Blank leaves it to the provider.</small></div>
          <div><label for="maxTokens">Max output tokens</label><input id="maxTokens" v-model="draft.form.maxTokens" type="number" min="1" placeholder="No limit" :disabled="locked('maxTokens')"><small>Per model request. Blank: no limit.</small></div>
          <div><label for="maxToolRounds">Max tool turns</label><input id="maxToolRounds" v-model="draft.form.maxToolRounds" type="number" min="1" max="50" :disabled="locked('maxToolRounds')"><small>Tool calls allowed per reply.</small></div>
        </div>
      </section>
      <section class="set-group">
        <header><h3>Image generation</h3><p>The image model and defaults used by the generate image tool.</p></header>
        <div class="set-grid">
          <div><label for="imageModel">Image model</label><input id="imageModel" v-model="draft.form.imageModel" :disabled="locked('imageModel')" placeholder="Off"><small>Provider model ID. Blank disables image generation.</small></div>
          <div v-if="store.admin"><label for="imageBaseUrl">Image endpoint</label><input id="imageBaseUrl" v-model="draft.form.imageBaseUrl" :disabled="locked('imageBaseUrl')" placeholder="Default model connection"><small>Blank uses the default model connection.</small></div>
          <div v-if="store.admin"><label for="imageApiKey">Image API key</label><input id="imageApiKey" v-model="draft.form.imageApiKey" type="password" autocomplete="new-password" spellcheck="false" :disabled="locked('imageApiKey') || draft.form.clearImageApiKey === 'true'" :placeholder="store.cfg?.hasImageApiKey ? 'Set; blank keeps it' : 'Optional'"><small>Write-only. A separate endpoint never receives the chat connection's key.</small></div>
          <div v-if="store.admin && store.cfg?.hasImageApiKey"><label for="clearImageApiKey">Remove image API key</label><input id="clearImageApiKey" v-model="draft.form.clearImageApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('imageApiKey')"><small>Remove the saved image key when changes are saved.</small></div>
          <div><label for="imageSize">Image size</label><select id="imageSize" v-model="draft.form.imageSize" :disabled="locked('imageSize')"><option v-for="[v, l] in IMAGE_SIZES" :key="v" :value="v">{{ l }}</option></select><small>Available sizes depend on the provider.</small></div>
          <div><label for="imageQuality">Image quality</label><select id="imageQuality" v-model="draft.form.imageQuality" :disabled="locked('imageQuality')"><option v-for="[v, l] in IMAGE_QUALITIES" :key="v" :value="v">{{ l }}</option></select></div>
          <div><label for="imageBackground">Image background</label><select id="imageBackground" v-model="draft.form.imageBackground" :disabled="locked('imageBackground')"><option v-for="[v, l] in IMAGE_BACKGROUNDS" :key="v" :value="v">{{ l }}</option></select></div>
          <div><label for="imageDetail">Image detail</label><select id="imageDetail" v-model="draft.form.imageDetail" :disabled="locked('imageDetail')"><option v-for="[v, l] in IMAGE_DETAILS" :key="v" :value="v">{{ l }}</option></select></div>
          <div><label for="imageFormat">Image format</label><select id="imageFormat" v-model="draft.form.imageFormat" :disabled="locked('imageFormat')"><option v-for="[v, l] in IMAGE_FORMATS" :key="v" :value="v">{{ l }}</option></select></div>
        </div>
      </section>
      <section class="set-group">
        <header><h3>Speech transcription</h3><p>Transcribe voice messages and audio attachments into text.</p></header>
        <div class="set-grid">
          <div><label for="transcriptionModel">Transcription model</label><input id="transcriptionModel" v-model="draft.form.transcriptionModel" :disabled="locked('transcriptionModel')" placeholder="Off"><small>Provider model ID. Blank disables transcription.</small></div>
          <div><label for="speechModel">Read aloud model</label><input id="speechModel" v-model="draft.form.speechModel" :disabled="locked('speechModel')" placeholder="Off"><small>Speech model ID, for example cx/speak. Blank disables read aloud.</small></div>
          <div v-if="store.admin"><label for="speechBaseUrl">Read aloud endpoint</label><input id="speechBaseUrl" v-model="draft.form.speechBaseUrl" :disabled="locked('speechBaseUrl')" placeholder="Default model connection"><small>Blank uses the default model connection.</small></div>
          <div v-if="store.admin"><label for="speechApiKey">Read aloud API key</label><input id="speechApiKey" v-model="draft.form.speechApiKey" type="password" autocomplete="new-password" spellcheck="false" :disabled="locked('speechApiKey') || draft.form.clearSpeechApiKey === 'true'" :placeholder="store.cfg?.hasSpeechApiKey ? 'Set; blank keeps it' : 'Default connection key'"><small>Write-only. A separate endpoint never receives the chat connection's key.</small></div>
          <div v-if="store.admin && store.cfg?.hasSpeechApiKey"><label for="clearSpeechApiKey">Remove read aloud API key</label><input id="clearSpeechApiKey" v-model="draft.form.clearSpeechApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('speechApiKey')"><small>Remove the saved speech key when changes are saved.</small></div>
          <div><label for="transcriptionLanguage">Transcription language</label><input id="transcriptionLanguage" v-model="draft.form.transcriptionLanguage" :disabled="locked('transcriptionLanguage')" placeholder="Automatic" autocapitalize="none" spellcheck="false"><small>Optional language code, such as tr. Blank lets the provider detect it.</small></div>
          <div v-if="store.admin"><label for="transcriptionBaseUrl">Transcription endpoint</label><input id="transcriptionBaseUrl" v-model="draft.form.transcriptionBaseUrl" :disabled="locked('transcriptionBaseUrl')" placeholder="Default model connection"><small>Blank uses the default model connection.</small></div>
          <div v-if="store.admin"><label for="transcriptionApiKey">Transcription API key</label><input id="transcriptionApiKey" v-model="draft.form.transcriptionApiKey" type="password" autocomplete="new-password" spellcheck="false" :disabled="locked('transcriptionApiKey') || draft.form.clearTranscriptionApiKey === 'true'" :placeholder="store.cfg?.hasTranscriptionApiKey ? 'Set; blank keeps it' : 'Optional'"><small>Write-only. A separate endpoint never receives the chat connection's key.</small></div>
          <div v-if="store.admin && store.cfg?.hasTranscriptionApiKey"><label for="clearTranscriptionApiKey">Remove transcription API key</label><input id="clearTranscriptionApiKey" v-model="draft.form.clearTranscriptionApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('transcriptionApiKey')"><small>Remove the saved transcription key when changes are saved.</small></div>
        </div>
      </section>
      <section class="set-group">
        <header><h3>Live voice</h3><p>Talk with a compatible voice model in the current chat.</p></header>
        <div class="set-grid">
          <div><label for="liveModel">Live voice model</label><input id="liveModel" v-model="draft.form.liveModel" :disabled="locked('liveModel')" placeholder="Off"><small>Blank disables live voice.</small></div>
          <div><label for="liveVoice">Voice</label><input id="liveVoice" v-model="draft.form.liveVoice" :disabled="locked('liveVoice')"><small>Lowercase provider voice name, for example cove.</small></div>
          <div class="span-2"><label for="liveInstructions">Voice instructions</label><textarea id="liveInstructions" v-model="draft.form.liveInstructions" :disabled="locked('liveInstructions')" maxlength="16000" rows="3" /><small>Optional instructions for the voice model.</small></div>
          <div v-if="store.admin"><label for="liveBaseUrl">Live voice endpoint</label><input id="liveBaseUrl" v-model="draft.form.liveBaseUrl" :disabled="locked('liveBaseUrl')" placeholder="Default model connection"><small>Blank uses the default model connection.</small></div>
          <div v-if="store.admin"><label for="liveApiKey">Live voice API key</label><input id="liveApiKey" v-model="draft.form.liveApiKey" type="password" autocomplete="new-password" :disabled="locked('liveApiKey') || draft.form.clearLiveApiKey === 'true'" :placeholder="store.cfg?.hasLiveApiKey ? 'Set; blank keeps it' : 'Optional'"><small>Write-only. The default key is reused only on the same origin.</small></div>
          <div v-if="store.admin && store.cfg?.hasLiveApiKey"><label for="clearLiveApiKey">Remove live voice API key</label><input id="clearLiveApiKey" v-model="draft.form.clearLiveApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('liveApiKey')"><small>Remove the saved key when changes are saved.</small></div>
        </div>
      </section>
      <section class="set-group">
        <header><h3>Caching</h3><p>Keeps the repeated start of a chat cheap to resend.</p></header>
        <div class="set-grid">
          <div v-if="store.admin"><label for="cache">Prompt caching</label>
            <select id="cache" v-model="draft.form.cache" :disabled="locked('cache')"><option value="true">On</option><option value="false">Off</option></select></div>
          <div><label for="cacheMode">Cache style</label>
            <select id="cacheMode" v-model="draft.form.cacheMode" :disabled="locked('cacheMode')"><option v-for="[v, l] in CACHE_MODES" :key="v" :value="v">{{ l }}</option></select>
            <small>Automatic is right for OpenRouter and local models; set it for other gateways.</small></div>
          <div><label for="cacheTtl">Prompt cache lifetime</label>
            <select id="cacheTtl" v-model="draft.form.cacheTtl" :disabled="locked('cacheTtl')"><option v-for="[v, l] in CACHE_TTLS" :key="v" :value="v">{{ l }}</option></select>
            <small>Anthropic models. 1 hour costs more to write, survives longer pauses.</small></div>
        </div>
      </section>
      <section v-if="store.admin" class="set-group">
        <header><h3>Advanced</h3></header>
        <div class="set-grid">
          <div><label for="reasoningReplay">Replay past reasoning</label>
            <select id="reasoningReplay" v-model="draft.form.reasoningReplay" :disabled="locked('reasoningReplay')"><option v-for="[v, l] in REASONING_REPLAY" :key="v" :value="v">{{ l }}</option></select></div>
          <div class="span-2"><label for="extraBody">Extra request body (JSON)</label>
            <textarea id="extraBody" v-model="draft.form.extraBody" class="mono" rows="4" spellcheck="false" placeholder="{}" :disabled="locked('extraBody')" />
            <small>Merged into every completion request, e.g. gateway routing.</small></div>
        </div>
      </section>
    </div>
    <SaveBar />
  </section>
</template>
