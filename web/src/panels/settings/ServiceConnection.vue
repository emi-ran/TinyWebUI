<script setup lang="ts">
/**
 * The optional own endpoint and key of a service card. Most people use the
 * default model connection, so that is one quiet line; the two fields appear
 * on request, or at once when something is already set. The key is
 * write-only: removing it is a draft flag (`clear<Name>ApiKey`) the page can undo.
 */
import { computed, ref, watch } from 'vue';
import { t } from '../../i18n/i18n.ts';
import type { Form } from './draft.ts';

const props = defineProps<{
  form: Form,
  /** Setting prefix: `image` means imageBaseUrl, imageApiKey, clearImageApiKey. */
  name: string,
  /** The endpoint field's label, e.g. "Image endpoint". */
  label: string,
  hasKey: boolean,
  locked: (key: string) => boolean,
  note: string,
  keyPlaceholder?: string
}>();

const urlKey = computed(() => `${props.name}BaseUrl`);
const keyKey = computed(() => `${props.name}ApiKey`);
const clearKey = computed(() => `clear${props.name[0].toUpperCase()}${props.name.slice(1)}ApiKey`);
const clearing = computed(() => props.form[clearKey.value] === 'true');
const configured = computed(() => !!props.form[urlKey.value]?.trim() || props.hasKey || !!props.form[keyKey.value] || clearing.value);

const shown = ref(configured.value);
watch(configured, (on) => { if (on) shown.value = true; });
</script>

<template>
  <div class="svc-conn">
    <p v-if="!shown" class="svc-conn-line">
      <span>{{ t('Uses the default model connection.') }}</span>
      <button type="button" class="scard-link" :disabled="locked(urlKey)" @click="shown = true">{{ t('Use a separate endpoint') }}</button>
    </p>
    <div v-else class="svc-conn-grid">
      <div class="sfield">
        <label :for="urlKey">{{ label }}</label>
        <input :id="urlKey" v-model="form[urlKey]" :disabled="locked(urlKey)" :placeholder="t('Default model connection')">
      </div>
      <div class="sfield">
        <label :for="keyKey">{{ t('API key') }}</label>
        <input :id="keyKey" v-model="form[keyKey]" type="password" autocomplete="new-password" spellcheck="false" :disabled="locked(keyKey) || clearing" :placeholder="hasKey ? t('Set; blank keeps it') : (keyPlaceholder || t('Optional'))">
        <div class="svc-key-row">
          <small>{{ note }}</small>
          <template v-if="hasKey">
            <span v-if="clearing" class="svc-key-state" role="status">{{ t('Key will be removed when you save') }} <button type="button" class="scard-link" :disabled="locked(keyKey)" @click="form[clearKey] = 'false'">{{ t('Undo') }}</button></span>
            <button v-else :id="clearKey" type="button" class="scard-link" :disabled="locked(keyKey)" @click="form[clearKey] = 'true'">{{ t('Remove saved key') }}</button>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>
