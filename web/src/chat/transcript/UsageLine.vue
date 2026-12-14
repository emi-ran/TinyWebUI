<script setup lang="ts">
/** One round's usage, or a turn's total: tokens in and out, and what the cache did. */
import { computed } from 'vue';
import { tally, type RawUsage } from '../../../../shared/usage.ts';
import { locale, t } from '../../i18n/i18n.ts';

const props = defineProps<{ raws: RawUsage[], label?: string }>();
const fmt = (n: number) => n.toLocaleString(locale);

const text = computed(() => {
  const u = tally(props.raws);
  const bits: string[] = [];
  if (props.label) bits.push(props.label);
  bits.push(t('{n} in', { n: fmt(u.in) }), t('{n} out', { n: fmt(u.out) }));
  if (u.cached) bits.push(t('{n} cached ({pct}%)', { n: fmt(u.cached), pct: u.in ? Math.round((u.cached / u.in) * 100) : 0 }));
  if (u.written) bits.push(t('{n} written', { n: fmt(u.written) }));
  if (u.discount) bits.push(t('cache saved {amount}', { amount: u.discount.toFixed(4) }));
  if (!u.cached && !u.written) bits.push(u.reported ? t('no cache hit') : t('cache not reported'));
  // A round served by a different upstream has a cold cache through no fault
  // of the prefix, and this is the only place that shows.
  if (u.providers.length) bits.push(t('via {providers}', { providers: u.providers.join(' + ') }));
  return bits.join(' · ');
});
// The raw usage objects, for when a provider reports something this does not read.
const raw = computed(() => JSON.stringify(props.raws, null, 2));
</script>

<template>
  <div class="usage" :title="raw">{{ text }}</div>
</template>
