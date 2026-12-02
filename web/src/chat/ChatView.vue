<script setup lang="ts">
import { computed } from 'vue';
import { useChat } from '../stores/chat.ts';
import Transcript from './transcript/Transcript.vue';
import ChatDocs from './transcript/ChatDocs.vue';
import Outline from './transcript/Outline.vue';
import EmptyState from './transcript/EmptyState.vue';
import TaskCard from './composer/TaskCard.vue';
import Composer from './composer/Composer.vue';
import LiveVisual from './live/LiveVisual.vue';
import { useLive } from '../stores/live.ts';

const chat = useChat();
const live = useLive();
// The same title bar as Files and MCP, so the transcript has an edge to scroll under.
const title = computed(() => chat.model.chat.title || 'New chat');
</script>

<template>
  <div v-if="!live.blank" class="panel-head chat-head"><h2 :title="title">{{ title }}</h2></div>
  <Transcript />
  <ChatDocs />
  <Outline />
  <EmptyState v-if="live.blank" />
  <footer>
    <div class="live-slot" :class="{ open: live.active }">
    <Transition name="live-visual">
      <div v-if="live.active" class="live-area">
        <LiveVisual :state="live.state" :levels="live.levels" />
        <div class="live-status" aria-live="polite">
          <span>{{ live.status }}</span>
          <template v-if="!live.error && live.remaining <= 60"><span class="live-ending">Call ends in {{ Math.floor(live.remaining / 60) }}:{{ String(live.remaining % 60).padStart(2, '0') }}</span><button type="button" class="link live-continue" @click="live.renew()">Keep talking</button></template>
          <template v-if="live.error"><button type="button" class="link" @click="live.start()">Retry</button><button type="button" class="link" @click="live.end()">Close</button></template>
        </div>
      </div>
    </Transition>
    </div>
    <TaskCard />
    <Composer />
  </footer>
</template>
