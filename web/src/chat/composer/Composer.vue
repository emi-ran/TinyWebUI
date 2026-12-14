<script setup lang="ts">
/**
 * The message box. While a turn runs, send becomes stop -- unless something
 * is typed, which the arrow then queues into the turn (Enter steers it,
 * Alt+Enter holds it for later). Staged files sit inside the box, above the
 * text, so what goes with the message is read with it.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { useUi } from '../../stores/ui.ts';
import { useLive } from '../../stores/live.ts';
import { useSession } from '../../stores/session.ts';
import { useConfig } from '../../stores/config.ts';
import { useAttachments } from '../../stores/attachments.ts';
import { FEATURE } from '../../../../shared/features.ts';
import Icon from '../../ui/Icon.vue';
import QueueBar from './QueueBar.vue';
import AttachmentTray from './AttachmentTray.vue';
import ComposerBar from './ComposerBar.vue';
import MessageInput from './MessageInput.vue';
import VoiceRecorder from './VoiceRecorder.vue';
import { preserveStudyMarker, stripStudyMarker } from '../../../../shared/study_results.ts';

const chat = useChat();
const visibleDraft = computed({ get: () => stripStudyMarker(chat.draft), set: (value: string) => { chat.draft = preserveStudyMarker(value, chat.draft); } });
const ui = useUi();
const live = useLive();
const session = useSession();
const config = useConfig();
const attachments = useAttachments();

const input = ref<InstanceType<typeof MessageInput>>();
const bar = ref<InstanceType<typeof ComposerBar>>();
const voice = ref<InstanceType<typeof VoiceRecorder>>();

const stop = computed(() => !voice.value?.active && chat.busy && !chat.draft.trim());
const canStartLive = computed(() => !live.active && !voice.value?.active && !chat.busy && !chat.loading && !chat.draft.trim() && !attachments.pending.length && session.can(FEATURE.LIVE_VOICE) && Boolean(config.cfg?.liveModel?.trim()));
const sendLabel = computed(() => canStartLive.value ? 'Start voice conversation' : voice.value?.active ? 'Transcribe and send recording' : stop.value ? 'Stop' : chat.busy ? 'Queue message (Alt+Enter: hold for later)' : 'Send');
function submit() {
  if (live.active) { void live.sendText(); return; }
  if (canStartLive.value) { void live.start(); return; }
  if (voice.value?.active) voice.value.submit(); else void chat.send();
}

function autosize() {
  const el = input.value?.el;
  if (!(el instanceof HTMLTextAreaElement)) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 190)}px`;
}
watch(() => chat.draft, () => nextTick(autosize));
watch(() => chat.focusTick, () => { if (!ui.narrow) nextTick(() => input.value?.focus()); });

const TOUCH = matchMedia('(pointer: coarse)');

// A tap on send must not take focus from the box: the phone keyboard would close,
// the page would resize under the finger and the tap would be lost.
function keepKeyboard(e: MouseEvent) {
  if (input.value?.el === document.activeElement) e.preventDefault();
}

function onKey(e: KeyboardEvent) {
  // On touch devices Enter inserts a newline; the send button sends.
  if (TOUCH.matches && e.key === 'Enter') return;
  if (voice.value?.active && e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); return; }
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  if (live.active) { void live.sendText(); return; }
  if (e.altKey && chat.busy) chat.holdInput();
  else chat.send();
}

// On first open focus the box on every device (phones too, only for a blank chat, so the
// keyboard comes up ready to type); later focus requests still skip narrow screens.
onMounted(() => { if (!ui.narrow || chat.empty) input.value?.focus(); });
</script>

<template>
  <form id="form" class="composer" @submit.prevent="submit" @dragover.prevent @dragenter.prevent @drop.prevent="bar?.stageAll($event.dataTransfer?.files)">
    <QueueBar />
    <AttachmentTray />
    <MessageInput id="input" ref="input" v-model="visibleDraft" class="composer-input" rows="1" aria-label="Message"
              :placeholder="live.active ? 'Type…' : chat.busy ? 'Add a message to this turn…' : 'Ask anything…'" @keydown="onKey" @paste="bar?.onPaste($event)" @files="bar?.stageAll($event)" />
    <ComposerBar ref="bar" :centred="live.blank" :live="live.active">
      <VoiceRecorder v-if="!live.active" ref="voice" />
      <template v-if="live.active">
        <button v-if="chat.draft.trim()" class="primary composer-send" type="submit" aria-label="Send" @mousedown="keepKeyboard"><Icon name="send" /></button>
        <button class="icon-btn live-mute" type="button" :aria-label="live.muted ? 'Unmute microphone' : 'Mute microphone'" :aria-pressed="live.muted" @click="live.toggleMute"><Icon name="mic" /></button>
        <button class="primary composer-send live-start" type="button" aria-label="End voice conversation" @click="live.end()"><Icon name="x" /></button>
      </template>
      <button v-else id="send" class="primary composer-send" type="submit" :class="{ stop, 'live-start': canStartLive }" :aria-label="sendLabel" :disabled="voice?.state === 'starting' || voice?.state === 'transcribing'" @mousedown="keepKeyboard"
              :title="chat.busy && !stop && !voice?.active ? 'Enter: next step · Alt+Enter: hold for later' : ''">
        <Transition name="live-icon" mode="out-in"><Icon :key="canStartLive ? 'waveform' : stop ? 'stop' : 'send'" :name="canStartLive ? 'waveform' : stop ? 'stop' : 'send'" /></Transition>
      </button>
    </ComposerBar>
  </form>
</template>
