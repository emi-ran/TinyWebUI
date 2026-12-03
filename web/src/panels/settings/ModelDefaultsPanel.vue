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
import SettingsCard from './SettingsCard.vue';
import ServiceConnection from './ServiceConnection.vue';

const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked, why } = store;
// Roles exist only with accounts; there, a role may set its own of these.
const session = useSession();

const model = (key: string) => (draft.value?.form[key] || '').trim();
// Bad JSON in the extra body opens its card, so the Save error has a field to point at.
const extraBodyBad = computed(() => {
  const raw = (draft.value?.form.extraBody || '').trim();
  if (!raw) return false;
  try { const v = JSON.parse(raw); return !v || typeof v !== 'object' || Array.isArray(v); } catch { return true; }
});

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
      <div class="mdl">
        <section class="mdl-group" aria-labelledby="mdl-chat">
          <h3 id="mdl-chat">Chat</h3>
          <div class="sfield">
            <label for="systemPrompt">System prompt</label>
            <textarea id="systemPrompt" v-model="draft.form.systemPrompt" rows="10" aria-label="System prompt" :disabled="locked('systemPrompt')" :title="why('systemPrompt')" />
            <small>Sent at the start of every chat. A model can replace it{{ session.personal ? ', and a role can replace both under People & roles' : '' }}.</small>
          </div>
          <div class="sgrid sgrid-gen">
            <div class="sfield"><label for="temperature">Temperature</label><input id="temperature" v-model="draft.form.temperature" type="number" step="0.1" min="0" max="2" placeholder="Provider default" :disabled="locked('temperature')"><small>0 to 2. Blank: provider default.</small></div>
            <div class="sfield"><label for="maxTokens">Max output tokens</label><input id="maxTokens" v-model="draft.form.maxTokens" type="number" min="1" placeholder="No limit" :disabled="locked('maxTokens')"><small>Per request. Blank: no limit.</small></div>
            <div class="sfield"><label for="maxToolRounds">Max tool turns</label><input id="maxToolRounds" v-model="draft.form.maxToolRounds" type="number" min="1" max="50" :disabled="locked('maxToolRounds')"><small>Tool calls allowed per reply.</small></div>
          </div>
        </section>

        <section class="mdl-group" aria-labelledby="mdl-services">
          <h3 id="mdl-services">Services</h3>
          <SettingsCard title="Image generation" description="Used by the generate image tool." :summary="model('imageModel')">
            <div class="sfield"><label for="imageModel">Model</label><input id="imageModel" v-model="draft.form.imageModel" :disabled="locked('imageModel')" placeholder="Off"><small>Provider model ID. Blank turns it off.</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="image" label="Endpoint" :has-key="!!store.cfg?.hasImageApiKey" :locked="locked" note="Write-only. A separate endpoint never receives the chat key." />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="imageSize">Size</label><select id="imageSize" v-model="draft.form.imageSize" :disabled="locked('imageSize')"><option v-for="[v, l] in IMAGE_SIZES" :key="v" :value="v">{{ l }}</option></select><small>Depends on the provider.</small></div>
              <div class="sfield"><label for="imageQuality">Quality</label><select id="imageQuality" v-model="draft.form.imageQuality" :disabled="locked('imageQuality')"><option v-for="[v, l] in IMAGE_QUALITIES" :key="v" :value="v">{{ l }}</option></select></div>
              <div class="sfield"><label for="imageBackground">Background</label><select id="imageBackground" v-model="draft.form.imageBackground" :disabled="locked('imageBackground')"><option v-for="[v, l] in IMAGE_BACKGROUNDS" :key="v" :value="v">{{ l }}</option></select></div>
              <div class="sfield"><label for="imageDetail">Detail</label><select id="imageDetail" v-model="draft.form.imageDetail" :disabled="locked('imageDetail')"><option v-for="[v, l] in IMAGE_DETAILS" :key="v" :value="v">{{ l }}</option></select></div>
              <div class="sfield"><label for="imageFormat">Format</label><select id="imageFormat" v-model="draft.form.imageFormat" :disabled="locked('imageFormat')"><option v-for="[v, l] in IMAGE_FORMATS" :key="v" :value="v">{{ l }}</option></select></div>
            </div>
          </SettingsCard>

          <SettingsCard title="Voice input (transcription)" description="Turns voice messages and audio attachments into text." :summary="model('transcriptionModel')">
            <div class="sfield"><label for="transcriptionModel">Model</label><input id="transcriptionModel" v-model="draft.form.transcriptionModel" :disabled="locked('transcriptionModel')" placeholder="Off"><small>Provider model ID. Blank turns it off.</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="transcription" label="Endpoint" :has-key="!!store.cfg?.hasTranscriptionApiKey" :locked="locked" note="Write-only. A separate endpoint never receives the chat key." />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="transcriptionLanguage">Language</label><input id="transcriptionLanguage" v-model="draft.form.transcriptionLanguage" :disabled="locked('transcriptionLanguage')" placeholder="Automatic" autocapitalize="none" spellcheck="false"><small>Optional code, such as tr.</small></div>
            </div>
          </SettingsCard>

          <SettingsCard title="Read aloud" description="Speaks assistant answers aloud." :summary="model('speechModel')">
            <div class="sfield"><label for="speechModel">Model</label><input id="speechModel" v-model="draft.form.speechModel" :disabled="locked('speechModel')" placeholder="Off"><small>Speech model ID, for example cx/speak. Blank turns it off.</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="speech" label="Endpoint" :has-key="!!store.cfg?.hasSpeechApiKey" :locked="locked" note="Write-only. A separate endpoint never receives the chat key." key-placeholder="Default connection key" />
          </SettingsCard>

          <SettingsCard title="Live voice" description="Talk with a compatible voice model in the current chat." :summary="model('liveModel')">
            <div class="sfield"><label for="liveModel">Model</label><input id="liveModel" v-model="draft.form.liveModel" :disabled="locked('liveModel')" placeholder="Off"><small>Provider model ID. Blank turns it off.</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="live" label="Endpoint" :has-key="!!store.cfg?.hasLiveApiKey" :locked="locked" note="Write-only. The default key is reused only on the same origin." />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="liveVoice">Voice</label><input id="liveVoice" v-model="draft.form.liveVoice" :disabled="locked('liveVoice')"><small>Lowercase provider voice name, for example cove.</small></div>
              <div class="sfield sfield-wide"><label for="liveInstructions">Instructions</label><textarea id="liveInstructions" v-model="draft.form.liveInstructions" :disabled="locked('liveInstructions')" maxlength="16000" rows="3" /><small>Optional instructions for the voice model.</small></div>
            </div>
          </SettingsCard>
        </section>

        <section class="mdl-group" aria-labelledby="mdl-advanced">
          <h3 id="mdl-advanced">Advanced</h3>
          <SettingsCard title="Caching" description="Keeps the repeated start of a chat cheap to resend." :summary="draft.form.cache === 'true' ? 'On' : ''">
            <div class="sgrid sgrid-opts">
              <div v-if="store.admin" class="sfield"><label for="cache">Prompt caching</label>
                <select id="cache" v-model="draft.form.cache" :disabled="locked('cache')"><option value="true">On</option><option value="false">Off</option></select></div>
              <div class="sfield"><label for="cacheMode">Cache style</label>
                <select id="cacheMode" v-model="draft.form.cacheMode" :disabled="locked('cacheMode')"><option v-for="[v, l] in CACHE_MODES" :key="v" :value="v">{{ l }}</option></select>
                <small>Automatic is right for OpenRouter and local models; set it for other gateways.</small></div>
              <div class="sfield"><label for="cacheTtl">Prompt cache lifetime</label>
                <select id="cacheTtl" v-model="draft.form.cacheTtl" :disabled="locked('cacheTtl')"><option v-for="[v, l] in CACHE_TTLS" :key="v" :value="v">{{ l }}</option></select>
                <small>Anthropic models. 1 hour costs more to write, survives longer pauses.</small></div>
            </div>
          </SettingsCard>
          <SettingsCard v-if="store.admin" title="Reasoning and request body" description="Replay past reasoning and add fields to every request." :summary="draft.form.extraBody?.trim() ? 'Custom body' : ''" :invalid="extraBodyBad">
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="reasoningReplay">Replay past reasoning</label>
                <select id="reasoningReplay" v-model="draft.form.reasoningReplay" :disabled="locked('reasoningReplay')"><option v-for="[v, l] in REASONING_REPLAY" :key="v" :value="v">{{ l }}</option></select></div>
              <div class="sfield sfield-wide"><label for="extraBody">Extra request body (JSON)</label>
                <textarea id="extraBody" v-model="draft.form.extraBody" class="mono" rows="4" spellcheck="false" placeholder="{}" :disabled="locked('extraBody')" />
                <small>Merged into every completion request, e.g. gateway routing.</small></div>
            </div>
          </SettingsCard>
        </section>
      </div>
    </div>
    <SaveBar />
  </section>
</template>
