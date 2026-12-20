<script setup lang="ts">
import Select from '../../ui/Select.vue';
import { lang, setLang, t, type Lang } from '../../i18n/i18n.ts';
</script>

<template>
  <section class="set-group">
    <header><h3>{{ t('Language') }}</h3></header>
    <div class="set-grid">
      <div>
        <label for="uiLanguage">{{ t('Interface language') }}</label>
        <Select id="uiLanguage" :value="lang" @change="setLang(($event.target as HTMLSelectElement).value as Lang)">
          <option value="tr">Türkçe</option>
          <option value="en">English</option>
        </Select>
      </div>
    </div>
  </section>
</template>
