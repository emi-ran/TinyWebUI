<script setup lang="ts">
/** Notifications, for this browser. Applies as it is switched; there is no Save. */
import { onMounted, ref } from 'vue';
import { disablePush, enablePush, pushEnabled, pushSupported } from '../../core/push.ts';
import { t } from '../../i18n/i18n.ts';

const on = ref(false);
const busy = ref(false);
const error = ref('');

onMounted(async () => { on.value = await pushEnabled().catch(() => false); });

async function toggle(e: Event) {
  const wanted = (e.target as HTMLInputElement).checked;
  busy.value = true;
  error.value = '';
  try { await (wanted ? enablePush() : disablePush()); } catch (err) { error.value = (err as Error).message; }
  on.value = await pushEnabled().catch(() => false);
  // Set by hand: the box keeps its click when `on` did not change.
  (e.target as HTMLInputElement).checked = on.value;
  busy.value = false;
}
</script>

<template>
  <section v-if="pushSupported" class="set-group mine">
    <header><h3>{{ t('Notifications') }}</h3></header>
    <label class="theme-share"><input type="checkbox" :checked="on" :disabled="busy" @change="toggle"> {{ t('Notify me when an answer is ready') }}</label>
    <span class="pw-msg" role="status">{{ error }}</span>
  </section>
</template>
