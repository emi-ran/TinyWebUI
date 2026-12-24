<script setup lang="ts">
/**
 * The message box. While a turn runs, send becomes stop -- unless something
 * is typed or staged, which the arrow then sends into the turn (Enter steers
 * it or waits for its end, as set in Appearance; Alt+Enter holds it for later). Staged files sit inside the box, above the
 * text, so what goes with the message is read with it.
 */
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { useUi } from '../../stores/ui.ts';
import { useLive } from '../../stores/live.ts';
import { useSession } from '../../stores/session.ts';
import { useConfig } from '../../stores/config.ts';
import { useAttachments } from '../../stores/attachments.ts';
import { useResearch } from '../../stores/research.ts';
import { FEATURE } from '../../../../shared/features.ts';
import Icon from '../../ui/Icon.vue';
import QueueBar from './QueueBar.vue';
import AttachmentTray from './AttachmentTray.vue';
import ComposerBar from './ComposerBar.vue';
import MessageInput from './MessageInput.vue';
import VoiceRecorder from './VoiceRecorder.vue';
import { preserveStudyMarker, stripStudyMarker } from '../../../../shared/study_results.ts';
import { t } from '../../i18n/i18n.ts';

const chat = useChat();
const visibleDraft = computed({ get: () => stripStudyMarker(chat.draft), set: (value: string) => { chat.draft = preserveStudyMarker(value, chat.draft); } });
const ui = useUi();
const live = useLive();
const session = useSession();
const config = useConfig();
const attachments = useAttachments();
const research = useResearch();

const input = ref<InstanceType<typeof MessageInput>>();
const bar = ref<InstanceType<typeof ComposerBar>>();
const voice = ref<InstanceType<typeof VoiceRecorder>>();

const researchIntercept = computed(() => !live.active && (Boolean(research.editingRunId) || Boolean(research.followUpRunId) || research.enabled));
const steers = computed(() => ui.busySend === 'steer');
const placeholder = computed(() => {
  if (live.active) return t('Type…');
  if (research.editingRunId) return t('Describe changes to the research plan…');
  if (research.followUpRunId) return t('Ask a follow-up question…');
  if (research.enabled) return t('What would you like to research…');
  if (!chat.busy) return t('Ask anything…');
  return steers.value ? t('Steer the answer…') : t('Write the next message…');
});
const stop = computed(() => !voice.value?.active && chat.busy && !chat.draft.trim() && !attachments.pending.length);
const canStartLive = computed(() => !live.active && !voice.value?.active && !chat.busy && !chat.loading && !chat.draft.trim() && !attachments.pending.length && !researchIntercept.value && session.can(FEATURE.LIVE_VOICE) && Boolean(config.cfg?.liveModel?.trim()));
const sendLabel = computed(() => (chat.preparing || research.submitting) ? t('Preparing') : canStartLive.value ? t('Start voice conversation') : voice.value?.active ? t('Transcribe and send recording') : stop.value ? t('Stop') : chat.busy ? steers.value ? t('Steer the answer (Alt+Enter: hold for later)') : t('Send after this answer (Alt+Enter: hold for later)') : t('Send'));
// A second tap on the same spot must not immediately stop the turn just sent.
let stopAfter = 0;
watch(() => attachments.pending.length, (n) => {
  if (n > 0 && research.followUpRunId) research.leaveFollowUp(true);
});

function submitResearch(): boolean {
  const text = visibleDraft.value.trim();
  if (!text) return false;
  if (research.editingRunId) { chat.draft = ''; void research.submitEdit(text); return true; }
  if (research.followUpRunId) {
    if (attachments.pending.length > 0) { research.leaveFollowUp(true); return false; }
    chat.draft = '';
    void research.submitFollowUp(text);
    return true;
  }
  if (research.enabled && !chat.busy) { chat.draft = ''; void research.submitQuestion(text); return true; }
  return false;
}
function submit() {
  if (chat.preparing || research.submitting || (stop.value && performance.now() < stopAfter)) return;
  if (!stop.value && !canStartLive.value && !live.active) stopAfter = performance.now() + 350;
  if (live.active) { void live.sendText(); return; }
  if (canStartLive.value) { void live.start(); return; }
  if (voice.value?.active) { voice.value.submit(); return; }
  if (submitResearch()) return;
  void chat.send();
}

const TOUCH = matchMedia('(pointer: coarse)');
function autosize() {
  const el = input.value?.el;
  if (!(el instanceof HTMLTextAreaElement)) return;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 190)}px`;
}
if (!CSS.supports('field-sizing', 'content')) watch(() => chat.draft, autosize, { flush: 'post' });
watch(() => chat.focusTick, () => { if (!ui.narrow && !TOUCH.matches) nextTick(() => input.value?.focus()); });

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
  else if (!chat.preparing && !research.submitting) {
    if (!submitResearch()) void chat.send();
  }
}

// AppShell resolves the initial chat in its own mounted hook, after this child.
onMounted(async () => {
  await nextTick();
  if (!ui.narrow && !TOUCH.matches) { input.value?.focus(); return; }
  const field = input.value?.el;
  if (!field || !chat.empty || chat.chatId || ui.drawerOpen || live.active) return;
  if (document.activeElement !== document.body && document.activeElement !== field) return;
  field.dataset.startKeyboard = '';
  field.addEventListener('blur', () => { delete field.dataset.startKeyboard; }, { once: true });
  input.value?.focus();
  // Browsers can require user activation. The Android wrapper also sees the marker.
  const keyboard = (navigator as Navigator & { virtualKeyboard?: { show(): void } }).virtualKeyboard;
  if (document.activeElement === field) keyboard?.show();
});
</script>

<template>
  <form id="form" class="composer" @click.self="input?.focus()" @submit.prevent="submit" @dragover.prevent @dragenter.prevent @drop.prevent="bar?.stageAll($event.dataTransfer?.files)">
    <QueueBar />
    <div v-if="research.editingRunId" class="res-composer-mode">
      <Icon name="research" size=".95rem" />
      <span>{{ t('Editing research plan') }}</span>
      <button type="button" class="icon-btn" :aria-label="t('Cancel')" @click="research.cancelEdit()">
        <Icon name="x" size=".9rem" />
      </button>
    </div>
    <AttachmentTray />
    <MessageInput id="input" ref="input" v-model="visibleDraft" class="composer-input" rows="1" :aria-label="t('Message')"
              :placeholder="placeholder" @keydown="onKey" @paste="bar?.onPaste($event)" @files="bar?.stageAll($event)" />
    <ComposerBar ref="bar" :centred="live.blank && !research.hasContent && !research.error" :live="live.active">
      <VoiceRecorder v-if="!live.active" ref="voice" />
      <template v-if="live.active">
        <button v-if="chat.draft.trim()" class="primary composer-send" type="submit" :aria-label="t('Send')" @mousedown="keepKeyboard"><Icon name="send" /></button>
        <button class="icon-btn live-mute" type="button" :aria-label="live.muted ? t('Unmute microphone') : t('Mute microphone')" :aria-pressed="live.muted" @click="live.toggleMute"><Icon name="mic" /></button>
        <button class="primary composer-send live-start" type="button" :aria-label="t('End voice conversation')" @click="live.end()"><Icon name="x" /></button>
      </template>
      <button v-else id="send" class="primary composer-send" type="submit" :class="{ stop, 'live-start': canStartLive }" :aria-label="sendLabel" :aria-busy="chat.preparing || research.submitting" :disabled="chat.preparing || research.submitting || voice?.state === 'starting' || voice?.state === 'transcribing'" @mousedown="keepKeyboard"
              :title="chat.busy && !stop && !voice?.active ? (steers ? t('Enter: steer the answer · Alt+Enter: hold for later') : t('Enter: send after this answer · Alt+Enter: hold for later')) : ''">
        <span v-if="chat.preparing || research.submitting" class="send-spinner" aria-hidden="true" />
        <Icon v-else :name="canStartLive ? 'waveform' : stop ? 'stop' : 'send'" />
      </button>
    </ComposerBar>
  </form>
</template>
