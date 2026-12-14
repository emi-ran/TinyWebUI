<script setup lang="ts">
import { t } from '../../i18n/i18n.ts';
const props = defineProps<{ status?: string | null }>();
const LABEL: Record<string, string> = { completed: t('succeeded'), failed: t('failed'), running: t('running'), queued: t('queued') };
const known = props.status ? LABEL[props.status] : undefined;
</script>

<template>
  <span class="automation-pill" :class="known ? `is-${status}` : status ? 'is-failed' : 'is-never'" :title="status && !known ? status : undefined">
    {{ known || status || t('never run') }}
  </span>
</template>
