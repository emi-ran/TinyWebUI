<script setup lang="ts">
/** What Enter does while an answer is being written, for this browser. Applies as it is picked. */
import Select from '../../ui/Select.vue';
import { useUi, type BusySend } from '../../stores/ui.ts';
import { t } from '../../i18n/i18n.ts';

const ui = useUi();
</script>

<template>
  <section class="set-group">
    <header><h3>{{ t('Messages') }}</h3></header>
    <div class="set-grid">
      <div>
        <label for="busySend">{{ t('A message sent while an answer is being written') }}</label>
        <Select id="busySend" :value="ui.busySend" @change="ui.setBusySend(($event.target as HTMLSelectElement).value as BusySend)">
          <option value="steer">{{ t('Steers the answer at the next suitable point') }}</option>
          <option value="followup">{{ t('Waits until the answer is done') }}</option>
        </Select>
      </div>
    </div>
  </section>
</template>
