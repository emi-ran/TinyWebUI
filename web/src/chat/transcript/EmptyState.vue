<script setup lang="ts">
/** A fresh chat: the mascot, a greeting, and the composer centred under it; started in a folder, it says which. */
import { computed } from 'vue';
import { useSession } from '../../stores/session.ts';
import { useChat } from '../../stores/chat.ts';
import { useChats } from '../../stores/chats.ts';
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

const session = useSession();
const chat = useChat();
const chats = useChats();
const research = useResearch();
const hour = new Date().getHours();
const greeting = computed(() => {
  const name = session.me.user?.name?.split(/\s+/)[0];
  const part = hour < 5 ? t('Up late') : hour < 12 ? t('Good morning') : hour < 18 ? t('Good afternoon') : t('Good evening');
  return name ? t('{greeting}, {name}', { greeting: part, name }) : part;
});
// A way to start: the words go in the box for the person to finish.
function start(text: string) {
  chat.draft = text;
  chat.focusTick++;
}
function startResearch() { research.toggleEnabled(true); }
const folder = computed(() => (chat.draftFolder && chats.folders.includes(chat.draftFolder) ? chat.draftFolder : null));
</script>

<template>
  <div id="hello">
    <template v-if="research.enabled">
      <Icon class="hello-research-icon" name="research" size="2.75rem" />
      <h2>{{ t('Deep Research') }}</h2>
      <p class="hello-research-text">{{ t('Ask a question, approve the plan, get a report with sources.') }}</p>
      <div v-if="research.allowDeep" class="hello-research-modes" role="group" :aria-label="t('Research depth')">
        <button type="button" :class="{ active: research.mode === 'standard' }" :aria-pressed="research.mode === 'standard'" @click="research.setMode('standard')">
          <strong>{{ t('Standard') }}</strong>
          <span class="hello-research-time">{{ t('About {count} min', { count: 5 }) }}</span>
          <span>{{ t('For most questions') }}</span>
        </button>
        <button type="button" :class="{ active: research.mode === 'deep' }" :aria-pressed="research.mode === 'deep'" @click="research.setMode('deep')">
          <strong>{{ t('Deep') }}</strong>
          <span class="hello-research-time">{{ t('About {count} min', { count: 20 }) }}</span>
          <span>{{ t('For comparisons and detail') }}</span>
        </button>
      </div>
    </template>
    <template v-else>
    <img class="hello-mascot" src="/favicon.svg" alt="" aria-hidden="true">
    <h2>{{ chat.temporary ? t('Temporary chat') : greeting }}</h2>
    <p v-if="chat.temporary">{{ t("This chat won't appear in your history or be searched, and it is deleted when you leave it.") }}</p>
    <p v-else-if="!folder" class="hello-ask">{{ t('Ask anything, or attach files to get started.') }}</p>
    <div v-else class="hello-folder">
      <span class="hello-folder-name"><Icon name="folder" size=".95rem" />{{ folder }}</span>
      <span>{{ chats.prompts[folder] ? t('This chat goes in this project and follows its instructions.') : t('This chat goes in this project.') }}</span>
    </div>
    <div v-if="!chat.temporary && !folder" class="hello-starts">
      <button v-if="research.available" type="button" @click="startResearch"><Icon name="research" />{{ t('Research something in depth') }}</button>
      <button type="button" @click="start(t('Summarise this file: '))"><Icon name="files" />{{ t('Summarise a file') }}</button>
      <button type="button" @click="start(t('Fix this text: '))"><Icon name="edit" />{{ t('Fix a text') }}</button>
    </div>
    </template>
  </div>
</template>
