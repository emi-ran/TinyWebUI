<script setup lang="ts">
/** A fresh chat: the mascot, a greeting, and the composer centred under it; started in a folder, it says which. */
import { computed } from 'vue';
import { useSession } from '../../stores/session.ts';
import { useChat } from '../../stores/chat.ts';
import { useChats } from '../../stores/chats.ts';
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';

const session = useSession();
const chat = useChat();
const chats = useChats();
const research = useResearch();
const hour = new Date().getHours();
const greeting = computed(() => {
  const name = session.me.user?.name?.split(/\s+/)[0];
  const part = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${part}, ${name}` : part;
});
const folder = computed(() => (chat.draftFolder && chats.folders.includes(chat.draftFolder) ? chat.draftFolder : null));
</script>

<template>
  <div id="hello">
    <template v-if="research.enabled">
      <Icon class="hello-research-icon" name="research" size="2.75rem" />
      <h2>Deep Research</h2>
      <p class="hello-research-text">Ask a question that needs several sources. You get a plan to approve, then a report with citations you can check.</p>
      <div v-if="research.allowDeep" class="res-mode-switch" role="group" aria-label="Research depth">
        <button type="button" :class="{ active: research.mode === 'standard' }" :aria-pressed="research.mode === 'standard'" @click="research.setMode('standard')">Standard</button>
        <button type="button" :class="{ active: research.mode === 'deep' }" :aria-pressed="research.mode === 'deep'" @click="research.setMode('deep')">Deep</button>
      </div>
    </template>
    <template v-else>
    <img class="hello-mascot" src="/favicon.svg" alt="" aria-hidden="true">
    <h2>{{ chat.temporary ? 'Temporary chat' : greeting }}</h2>
    <p v-if="chat.temporary">This chat won't appear in your history or be searched, and it is deleted when you leave it.</p>
    <p v-else-if="!folder">Ask anything, or attach files to get started.</p>
    <div v-else class="hello-folder">
      <span class="hello-folder-name"><Icon name="folder" size=".95rem" />{{ folder }}</span>
      <span>{{ chats.prompts[folder] ? 'This chat goes in this project and follows its instructions.' : 'This chat goes in this project.' }}</span>
    </div>
    </template>
  </div>
</template>
