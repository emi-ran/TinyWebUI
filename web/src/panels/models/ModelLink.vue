<script setup lang="ts">
import type { ModelDraft } from '../settings/draft.ts';
import { t } from '../../i18n/i18n.ts';
import Icon from '../../ui/Icon.vue';

defineProps<{ model: ModelDraft, isDefault: boolean }>();
const emit = defineEmits<{ open: [] }>();
</script>

<template>
  <button type="button" class="model-link" :class="{ off: !model.enabled }" @click="emit('open')">
    <span class="model-text">
      <span class="model-name">{{ model.label || model.id || t('Untitled model') }}</span>
      <span class="model-sub">{{ [model.model || model.id, model.enabled ? '' : t('disabled')].filter(Boolean).join(' · ') }}</span>
    </span>
    <!-- Only what is switched off: on is the default and says nothing. -->
    <span class="model-chips">
      <span v-if="isDefault" class="chip chip-default">{{ t('default') }}</span>
      <span v-if="!model.images" class="chip">{{ t('no images') }}</span>
      <span v-if="!model.tools" class="chip">{{ t('no tools') }}</span>
    </span>
    <Icon class="chev" name="chevronRight" size="1rem" />
  </button>
</template>
