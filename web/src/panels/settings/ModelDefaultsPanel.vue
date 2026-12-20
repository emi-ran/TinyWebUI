<script setup lang="ts">
import Select from '../../ui/Select.vue';
/** Model defaults: the prompt, sampling, tool turns and caching every model inherits unless it sets its own. */
import { computed } from 'vue';
import { t } from '../../i18n/i18n.ts';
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
  <section :id="PANEL.MODEL_DEFAULTS" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Model defaults')">
    <SettingsHead :title="t('Model defaults')" />
    <div v-if="draft" class="settings-content">
      <div class="mdl">
        <section class="mdl-group" aria-labelledby="mdl-chat">
          <h3 id="mdl-chat">{{ t('Chat') }}</h3>
          <div class="sfield">
            <label for="systemPrompt">{{ t('System prompt') }}</label>
            <textarea id="systemPrompt" v-model="draft.form.systemPrompt" rows="10" :aria-label="t('System prompt')" :disabled="locked('systemPrompt')" :title="why('systemPrompt')" />
            <small>{{ session.personal ? t('Sent at the start of every chat. A model can replace it, and a role can replace both under People & roles.') : t('Sent at the start of every chat. A model can replace it.') }}</small>
          </div>
          <div class="sgrid sgrid-gen">
            <div class="sfield"><label for="temperature">{{ t('Temperature') }}</label><input id="temperature" v-model="draft.form.temperature" type="number" step="0.1" min="0" max="2" :placeholder="t('Provider default')" :disabled="locked('temperature')"><small>{{ t('0 to 2. Blank: provider default.') }}</small></div>
            <div class="sfield"><label for="maxTokens">{{ t('Max output tokens') }}</label><input id="maxTokens" v-model="draft.form.maxTokens" type="number" min="1" :placeholder="t('No limit')" :disabled="locked('maxTokens')"><small>{{ t('Per request. Blank: no limit.') }}</small></div>
            <div class="sfield"><label for="maxToolRounds">{{ t('Max tool turns') }}</label><input id="maxToolRounds" v-model="draft.form.maxToolRounds" type="number" min="1" max="50" :disabled="locked('maxToolRounds')"><small>{{ t('Tool calls allowed per reply.') }}</small></div>
          </div>
        </section>

        <section class="mdl-group" aria-labelledby="mdl-services">
          <h3 id="mdl-services">{{ t('Services') }}</h3>
          <SettingsCard :title="t('Image generation')" :description="t('Used by the generate image tool.')" :summary="model('imageModel')">
            <div class="sfield"><label for="imageModel">{{ t('Model') }}</label><input id="imageModel" v-model="draft.form.imageModel" :disabled="locked('imageModel')" :placeholder="t('Off')"><small>{{ t('Provider model ID. Blank turns it off.') }}</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="image" :label="t('Endpoint')" :has-key="!!store.cfg?.hasImageApiKey" :locked="locked" :note="t('Write-only. A separate endpoint never receives the chat key.')" />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="imageSize">{{ t('Size') }}</label><Select id="imageSize" v-model="draft.form.imageSize" :disabled="locked('imageSize')"><option v-for="[v, l] in IMAGE_SIZES" :key="v" :value="v">{{ l }}</option></Select><small>{{ t('Depends on the provider.') }}</small></div>
              <div class="sfield"><label for="imageQuality">{{ t('Quality') }}</label><Select id="imageQuality" v-model="draft.form.imageQuality" :disabled="locked('imageQuality')"><option v-for="[v, l] in IMAGE_QUALITIES" :key="v" :value="v">{{ l }}</option></Select></div>
              <div class="sfield"><label for="imageBackground">{{ t('Background') }}</label><Select id="imageBackground" v-model="draft.form.imageBackground" :disabled="locked('imageBackground')"><option v-for="[v, l] in IMAGE_BACKGROUNDS" :key="v" :value="v">{{ l }}</option></Select></div>
              <div class="sfield"><label for="imageDetail">{{ t('Detail') }}</label><Select id="imageDetail" v-model="draft.form.imageDetail" :disabled="locked('imageDetail')"><option v-for="[v, l] in IMAGE_DETAILS" :key="v" :value="v">{{ l }}</option></Select></div>
              <div class="sfield"><label for="imageFormat">{{ t('Format') }}</label><Select id="imageFormat" v-model="draft.form.imageFormat" :disabled="locked('imageFormat')"><option v-for="[v, l] in IMAGE_FORMATS" :key="v" :value="v">{{ l }}</option></Select></div>
            </div>
          </SettingsCard>

          <SettingsCard :title="t('Voice input (transcription)')" :description="t('Turns voice messages and audio attachments into text.')" :summary="model('transcriptionModel')">
            <div class="sfield"><label for="transcriptionModel">{{ t('Model') }}</label><input id="transcriptionModel" v-model="draft.form.transcriptionModel" :disabled="locked('transcriptionModel')" :placeholder="t('Off')"><small>{{ t('Provider model ID. Blank turns it off.') }}</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="transcription" :label="t('Endpoint')" :has-key="!!store.cfg?.hasTranscriptionApiKey" :locked="locked" :note="t('Write-only. A separate endpoint never receives the chat key.')" />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="transcriptionLanguage">{{ t('Language') }}</label><input id="transcriptionLanguage" v-model="draft.form.transcriptionLanguage" :disabled="locked('transcriptionLanguage')" :placeholder="t('Automatic')" autocapitalize="none" spellcheck="false"><small>{{ t('Optional code, such as tr.') }}</small></div>
            </div>
          </SettingsCard>

          <SettingsCard :title="t('Read aloud')" :description="t('Speaks assistant answers aloud.')" :summary="model('speechModel')">
            <div class="sfield"><label for="speechModel">{{ t('Model') }}</label><input id="speechModel" v-model="draft.form.speechModel" :disabled="locked('speechModel')" :placeholder="t('Off')"><small>{{ t('Speech model ID, for example cx/speak. Blank turns it off.') }}</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="speech" :label="t('Endpoint')" :has-key="!!store.cfg?.hasSpeechApiKey" :locked="locked" :note="t('Write-only. A separate endpoint never receives the chat key.')" :key-placeholder="t('Default connection key')" />
          </SettingsCard>

          <SettingsCard :title="t('Live voice')" :description="t('Talk with a compatible voice model in the current chat.')" :summary="model('liveModel')">
            <div class="sfield"><label for="liveModel">{{ t('Model') }}</label><input id="liveModel" v-model="draft.form.liveModel" :disabled="locked('liveModel')" :placeholder="t('Off')"><small>{{ t('Provider model ID. Blank turns it off.') }}</small></div>
            <ServiceConnection v-if="store.admin" :form="draft.form" name="live" :label="t('Endpoint')" :has-key="!!store.cfg?.hasLiveApiKey" :locked="locked" :note="t('Write-only. The default key is reused only on the same origin.')" />
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="liveVoice">{{ t('Voice') }}</label><input id="liveVoice" v-model="draft.form.liveVoice" :disabled="locked('liveVoice')"><small>{{ t('Lowercase provider voice name, for example cove.') }}</small></div>
              <div class="sfield sfield-wide"><label for="liveInstructions">{{ t('Instructions') }}</label><textarea id="liveInstructions" v-model="draft.form.liveInstructions" :disabled="locked('liveInstructions')" maxlength="16000" rows="3" /><small>{{ t('Optional instructions for the voice model.') }}</small></div>
            </div>
          </SettingsCard>
        </section>

        <section class="mdl-group" aria-labelledby="mdl-advanced">
          <h3 id="mdl-advanced">{{ t('Advanced') }}</h3>
          <SettingsCard :title="t('Caching')" :description="t('Keeps the repeated start of a chat cheap to resend.')" :summary="draft.form.cache === 'true' ? t('On') : ''">
            <div class="sgrid sgrid-opts">
              <div v-if="store.admin" class="sfield"><label for="cache">{{ t('Prompt caching') }}</label>
                <Select id="cache" v-model="draft.form.cache" :disabled="locked('cache')"><option value="true">{{ t('On') }}</option><option value="false">{{ t('Off') }}</option></Select></div>
              <div class="sfield"><label for="cacheMode">{{ t('Cache style') }}</label>
                <Select id="cacheMode" v-model="draft.form.cacheMode" :disabled="locked('cacheMode')"><option v-for="[v, l] in CACHE_MODES" :key="v" :value="v">{{ l }}</option></Select>
                <small>{{ t('Automatic is right for OpenRouter and local models; set it for other gateways.') }}</small></div>
              <div class="sfield"><label for="cacheTtl">{{ t('Prompt cache lifetime') }}</label>
                <Select id="cacheTtl" v-model="draft.form.cacheTtl" :disabled="locked('cacheTtl')"><option v-for="[v, l] in CACHE_TTLS" :key="v" :value="v">{{ l }}</option></Select>
                <small>{{ t('Anthropic models. 1 hour costs more to write, survives longer pauses.') }}</small></div>
            </div>
          </SettingsCard>
          <SettingsCard v-if="store.admin" :title="t('Reasoning and request body')" :description="t('Replay past reasoning and add fields to every request.')" :summary="draft.form.extraBody?.trim() ? t('Custom body') : ''" :invalid="extraBodyBad">
            <div class="sgrid sgrid-opts">
              <div class="sfield"><label for="reasoningReplay">{{ t('Replay past reasoning') }}</label>
                <Select id="reasoningReplay" v-model="draft.form.reasoningReplay" :disabled="locked('reasoningReplay')"><option v-for="[v, l] in REASONING_REPLAY" :key="v" :value="v">{{ l }}</option></Select></div>
              <div class="sfield sfield-wide"><label for="extraBody">{{ t('Extra request body (JSON)') }}</label>
                <textarea id="extraBody" v-model="draft.form.extraBody" class="mono" rows="4" spellcheck="false" placeholder="{}" :disabled="locked('extraBody')" />
                <small>{{ t('Merged into every completion request, e.g. gateway routing.') }}</small></div>
            </div>
          </SettingsCard>
        </section>
      </div>
    </div>
    <SaveBar />
  </section>
</template>
