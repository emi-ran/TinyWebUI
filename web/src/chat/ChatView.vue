<script setup lang="ts">
import { APP_NAME } from '../../../shared/brand.ts';
import { computed, nextTick, ref, watch } from 'vue';
import { useChats } from '../stores/chats.ts';
import { useChat } from '../stores/chat.ts';
import Transcript from './transcript/Transcript.vue';
import ChatDocs from './transcript/ChatDocs.vue';
import Outline from './transcript/Outline.vue';
import EmptyState from './transcript/EmptyState.vue';
import TaskCard from './composer/TaskCard.vue';
import Composer from './composer/Composer.vue';
import LiveVisual from './live/LiveVisual.vue';
import { useLive } from '../stores/live.ts';
import { useResearch } from '../stores/research.ts';
import Icon from '../ui/Icon.vue';
import { t } from '../i18n/i18n.ts';

const chat = useChat();
const live = useLive();
const chats = useChats();
const research = useResearch();
const blank = computed(() => live.blank && !research.hasContent && !research.error);
// The same title bar as Files and MCP, so the transcript has an edge to scroll under.
// A chat that has no name of its own yet goes by the app's.
const title = computed(() => (!chat.model.chat.title || chat.model.chat.title === 'New chat' ? APP_NAME : chat.model.chat.title));
const editing = ref(false);
const draft = ref('');
const field = ref<HTMLInputElement>();
let touchStart: { id: number, x: number, y: number, time: number } | null = null;
let lastTap: { x: number, y: number, time: number } | null = null;
let lastTouch = 0;
watch(() => chat.chatId, () => { editing.value = false; touchStart = null; lastTap = null; });
function onTitlePointerDown(e: PointerEvent) {
  if (e.pointerType !== 'touch') return;
  if (!e.isPrimary) { touchStart = null; lastTap = null; return; }
  touchStart = { id: e.pointerId, x: e.clientX, y: e.clientY, time: Date.now() };
}
function onTitlePointerMove(e: PointerEvent) {
  if (touchStart && e.pointerId === touchStart.id && Math.hypot(e.clientX - touchStart.x, e.clientY - touchStart.y) > 12) {
    touchStart = null;
    lastTap = null;
    lastTouch = Date.now();
  }
}
function onTitlePointerUp(e: PointerEvent) {
  if (e.pointerType !== 'touch' || !touchStart || touchStart.id !== e.pointerId) return;
  const start = touchStart;
  touchStart = null;
  const now = Date.now();
  lastTouch = now;
  if (now - start.time > 500 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 12) { lastTap = null; return; }
  if (lastTap && now - lastTap.time <= 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) <= 24) {
    lastTap = null;
    startEdit();
  } else lastTap = { x: e.clientX, y: e.clientY, time: now };
}
function onTitlePointerCancel(e: PointerEvent) {
  if (e.pointerType === 'touch') { touchStart = null; lastTap = null; lastTouch = Date.now(); }
}
function onTitleDoubleClick() {
  // Touch can synthesize mouse double-clicks; only the pointer sequence handles those.
  if (Date.now() - lastTouch > 800) startEdit();
}
function startEdit() {
  if (!chat.chatId) return;
  draft.value = title.value;
  editing.value = true;
  nextTick(() => { field.value?.focus(); field.value?.select(); });
}
async function commitTitle() {
  if (!editing.value) return;
  editing.value = false;
  const id = chat.chatId;
  const name = draft.value.trim();
  if (!id || !name || name === title.value) return;
  try {
    const renamed = await chats.renameChat(id, name);
    if (chat.chatId === id) chat.model.chat.title = renamed;
  } catch (err) { chat.addError(t('Could not rename the chat: {message}', { message: (err as Error).message })); }
}
function onTitleKey(e: KeyboardEvent) {
  if (e.isComposing) return;
  if (e.key === 'Enter') { e.preventDefault(); void commitTitle(); }
  if (e.key === 'Escape') { e.preventDefault(); editing.value = false; }
}

</script>

<template>
  <div class="panel-head chat-head" :class="{ blank, tools: chat.chatId || chat.temporary }">
    <h2 v-if="!blank">
      <input v-if="editing" ref="field" v-model="draft" class="chat-head-input" maxlength="120" :aria-label="t('Chat title')"
             @keydown="onTitleKey" @blur="commitTitle">
      <button v-else-if="chat.chatId" type="button" class="chat-head-title" :title="t('{title} — double-click to rename', { title })"
              :aria-label="t('{title}. Press Enter to rename', { title })" @pointerdown="onTitlePointerDown" @pointermove="onTitlePointerMove" @pointerup="onTitlePointerUp" @pointercancel="onTitlePointerCancel"
              @dblclick="onTitleDoubleClick" @keydown.enter.prevent="startEdit" @keydown.space.prevent="startEdit">{{ title }}</button>
      <span v-else :title="title">{{ title }}</span>
    </h2>
    <!-- The message box's model picker is teleported here (ComposerBar.vue). -->
    <div id="model-slot" />
  </div>
  <!-- Over the title bar, or over the greeting while the chat has none: the two things a chat can do from here. -->
  <div class="chat-tools">
    <button v-if="chat.chatId" type="button" class="icon-btn" :aria-label="t('New chat')" :title="t('New chat')" @click="chat.newChat()"><Icon name="new" /></button>
    <button v-if="chat.temporary || (chat.empty && !chat.chatId)" type="button" class="icon-btn" :class="{ active: chat.temporary }"
            :aria-pressed="chat.temporary" :disabled="Boolean(chat.chatId)"
            :aria-label="chat.temporary ? t('Temporary chat') : t('Start a temporary chat')"
            :title="chat.chatId ? t('Temporary chat: deleted when you leave it') : chat.temporary ? t('Temporary chat on: click to turn off') : t('Temporary chat: not saved in your history')"
            @click="chat.setTemporary(!chat.temporary)"><Icon name="temporary" /></button>
  </div>
  <Transcript />
  <ChatDocs />
  <Outline />
  <EmptyState v-if="blank" />
  <footer>
    <div class="live-slot" :class="{ open: live.active }">
    <Transition name="live-visual">
      <div v-if="live.active" class="live-area">
        <LiveVisual :state="live.state" :levels="live.levels" />
        <div class="live-status" aria-live="polite">
          <span>{{ live.status }}</span>
          <template v-if="live.showEnding"><span class="live-ending">{{ t('Call ends in {time}', { time: `${Math.floor(live.countdown / 60)}:${String(live.countdown % 60).padStart(2, '0')}` }) }}</span><button type="button" class="link live-continue" @click="live.checking ? live.confirmPresence() : live.renew()">{{ t('Keep talking') }}</button></template>
          <template v-if="live.error"><button type="button" class="link" @click="live.start()">{{ t('Retry') }}</button><button type="button" class="link" @click="live.end()">{{ t('Close') }}</button></template>
        </div>
      </div>
    </Transition>
    </div>
    <TaskCard />
    <Composer />
  </footer>
</template>
