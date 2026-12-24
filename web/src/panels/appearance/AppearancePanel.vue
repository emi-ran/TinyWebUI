<script setup lang="ts">
/** Appearance: the theme, for this person and (for an admin) everyone's default. */
import { computed } from 'vue';
import { useTheme } from '../../stores/theme.ts';
import { PANEL } from '../../stores/panels.ts';
import { t } from '../../i18n/i18n.ts';
import { usePanel } from '../usePanel.ts';
import AppearanceSection from './AppearanceSection.vue';
import LanguageSection from './LanguageSection.vue';
import SendingSection from './SendingSection.vue';
import NotificationsSection from './NotificationsSection.vue';

const theme = useTheme();
const shown = computed(() => Boolean(theme.server && (theme.server.canChoose || (theme.server.multiUser && theme.server.canShare))));

// Re-read on open: an admin may have added or removed a theme since.
const { isOpen } = usePanel(PANEL.APPEARANCE, { onOpen: () => theme.load() });
</script>

<template>
  <section :id="PANEL.APPEARANCE" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Appearance')">
    <div class="panel-head"><h2>{{ t('Appearance') }}</h2></div>
    <div class="settings-content">
      <AppearanceSection />
      <p v-if="!shown" class="empty">{{ t('Your administrator sets the theme.') }}</p>
      <LanguageSection />
      <SendingSection />
      <NotificationsSection />
    </div>
  </section>
</template>
