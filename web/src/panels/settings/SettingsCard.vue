<script setup lang="ts">
/**
 * A collapsible settings card: a title, one line about it and its status
 * (the configured model, or a quiet "Off"), with the fields behind it. The
 * body stays in the DOM so a draft keeps its values, but while closed it is
 * `inert`: no tab stop, no reader. `invalid` opens the card by itself, so a
 * field with a problem is never hidden behind a closed header.
 */
import { ref, useId, watch } from 'vue';
import { t } from '../../i18n/i18n.ts';
import Icon from '../../ui/Icon.vue';

const props = defineProps<{ title: string, description?: string, summary?: string, invalid?: boolean }>();
const open = defineModel<boolean>('open', { default: false });
const uid = useId();
const bodyId = `${uid}-body`;
const body = ref<HTMLElement | null>(null);

watch(() => props.invalid, (bad) => { if (bad) open.value = true; }, { immediate: true });
// `inert` is set as a property: Vue would render the attribute as inert="false" when closed.
watch([open, body], () => { if (body.value) body.value.inert = !open.value; }, { immediate: true, flush: 'post' });
</script>

<template>
  <section class="scard" :class="{ open }">
    <button type="button" class="scard-head" :aria-expanded="open" :aria-controls="bodyId" @click="open = !open">
      <span class="scard-text">
        <span class="scard-title">{{ title }}</span>
        <span v-if="description" class="scard-desc">{{ description }}</span>
      </span>
      <span v-if="summary" class="scard-summary">{{ summary }}</span>
      <span v-else class="scard-off">{{ t('Off') }}</span>
      <Icon class="scard-chev" name="chevronDown" size="1rem" />
    </button>
    <div :id="bodyId" class="scard-slot" role="group" :aria-label="title">
      <div ref="body" class="scard-clip">
        <div class="scard-body"><slot /></div>
      </div>
    </div>
  </section>
</template>
