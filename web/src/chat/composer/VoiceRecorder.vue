<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { FEATURE } from '../../../../shared/features.ts';
import { canOfferMic, canSubmitVoice } from '../../model/dictation.ts';
import { useChat } from '../../stores/chat.ts';
import { useConfig } from '../../stores/config.ts';
import { useSession } from '../../stores/session.ts';
import Icon from '../../ui/Icon.vue';
import VoiceWaveform from './VoiceWaveform.vue';
import { t } from '../../i18n/i18n.ts';

/**
 * The mic and its recording row. In the composer (no `edit`) a transcript is
 * appended to the draft and sent; in an edit box it is emitted, and the box
 * appends it and runs its own resubmit.
 */
const props = defineProps<{ edit?: boolean, delegated?: boolean }>();
const emit = defineEmits<{ transcript: [text: string] }>();
const chat = useChat();
const config = useConfig();
const session = useSession();
const state = ref<'idle' | 'starting' | 'recording' | 'ready' | 'transcribing'>('idle');
const error = ref('');
const seconds = ref(0);
const available = computed(() => Boolean(config.cfg?.transcriptionModel?.trim()) && session.can(FEATURE.TRANSCRIPTION) && typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia) && ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].some((type) => MediaRecorder.isTypeSupported(type)));
const active = computed(() => state.value !== 'idle');
const offered = computed(() => canOfferMic(available.value, active.value, chat.editing !== null, Boolean(props.edit)));
// The live input, for the waveform while the mic is open.
const live = shallowRef<MediaStream | null>(null);
const elapsed = computed(() => `${Math.floor(seconds.value / 60)}:${String(seconds.value % 60).padStart(2, '0')}`);
// Where the recording was started: the chat, and the edit if one was open.
let place: { model: typeof chat.model, chatId: string | null, edit: typeof chat.questionEdit } | null = null;
let generation = 0;
let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let recording: Blob | null = null;
let controller: AbortController | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let chunks: Blob[] = [];
let bytes = 0;
let started = 0;
const maxBytes = 24 * 1024 * 1024;
let submitting = false;

function stopTracks() {
  stream?.getTracks().forEach((track) => track.stop());
  stream = null;
  live.value = null;
  clearInterval(timer);
  timer = undefined;
}
function cancel() {
  generation++;
  submitting = false;
  controller?.abort();
  controller = null;
  if (recorder && recorder.state !== 'inactive') recorder.stop();
  recorder = null;
  stopTracks();
  recording = null;
  chunks = [];
  state.value = 'idle';
  error.value = '';
}
async function start() {
  if (active.value) return;
  const id = ++generation;
  error.value = '';
  place = { model: chat.model, chatId: chat.chatId, edit: chat.questionEdit };
  state.value = 'starting';
  try {
    if (!window.isSecureContext) throw new Error(t('Microphone access requires HTTPS or localhost.'));
    const acquired = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (id !== generation) { acquired.getTracks().forEach((track) => track.stop()); return; }
    stream = acquired;
    live.value = acquired;
    const mimeType = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((type) => MediaRecorder.isTypeSupported(type));
    recorder = new MediaRecorder(acquired, { mimeType, audioBitsPerSecond: 128000 });
    const current = recorder;
    chunks = [];
    bytes = 0;
    current.ondataavailable = (event) => {
      if (id !== generation || !event.data.size) return;
      chunks.push(event.data);
      bytes += event.data.size;
      if (bytes >= maxBytes && current.state !== 'inactive') current.stop();
    };
    current.onerror = () => { if (id === generation) { cancel(); error.value = t('Recording failed. Please try again.'); } };
    current.onstop = () => {
      if (id !== generation) return;
      stopTracks();
      recording = new Blob(chunks, { type: current.mimeType.split(';')[0] });
      chunks = [];
      if (recording.size > 25 * 1024 * 1024) { cancel(); error.value = t('Recording is too large. Please record a shorter message.'); return; }
      state.value = 'ready';
    };
    current.start(1000);
    started = Date.now();
    seconds.value = 0;
    state.value = 'recording';
    timer = setInterval(() => {
      seconds.value = Math.floor((Date.now() - started) / 1000);
      if (seconds.value >= 600 && current.state !== 'inactive') current.stop();
    }, 1000);
  } catch (err) {
    if (id !== generation) return;
    cancel();
    const name = err instanceof Error ? err.name : '';
    error.value = name === 'NotAllowedError' ? t('Microphone permission was denied.') : name === 'NotFoundError' ? t('No microphone was found.') : err instanceof Error ? err.message : t('Could not start the microphone.');
  }
}
async function submit() {
  if (!canSubmitVoice(state.value, submitting)) return;
  submitting = true;
  const id = generation;
  if (state.value === 'recording' && recorder && recorder.state !== 'inactive') {
    const current = recorder;
    await new Promise<void>((resolve) => { current.addEventListener('stop', () => resolve(), { once: true }); current.stop(); });
  }
  if (id !== generation || !recording) { submitting = false; return; }
  state.value = 'transcribing';
  error.value = '';
  controller = new AbortController();
  try {
    const res = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': recording.type }, body: recording, signal: controller.signal });
    const out: unknown = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(t('Transcription failed. Retry or discard the recording.'));
    const text = typeof out === 'object' && out !== null && 'text' in out && typeof out.text === 'string' ? out.text.trim() : '';
    if (!text) throw new Error(t('No speech was recognised. Retry or discard the recording.'));
    if (id !== generation) return;
    if (props.edit || props.delegated) {
      // The edit box appends the text and resubmits; cancel() first so the mic is closed.
      cancel();
      emit('transcript', text);
      return;
    }
    chat.draft = [chat.draft.trim(), text].filter(Boolean).join('\n\n');
    cancel();
    await chat.send(true);
  } catch (err) {
    if (id !== generation) return;
    state.value = 'ready';
    error.value = err instanceof Error ? err.message : t('Transcription failed. Retry or discard the recording.');
  } finally { if (id === generation) { controller = null; submitting = false; } }
}
function onKey(event: KeyboardEvent) { if (event.key === 'Escape' && active.value) { event.preventDefault(); cancel(); } }
// Switching chat, or opening / closing an edit, ends the recording: a transcript never lands elsewhere.
// The same chat redrawn in place (a dropped connection, a run started elsewhere) does not.
function moved() {
  if (!place) return false;
  if (chat.loading && chat.loading !== place.chatId) return true;
  if (chat.questionEdit !== place.edit) return true;
  return chat.model !== place.model && (!place.chatId || chat.chatId !== place.chatId);
}
watch(() => [chat.model, chat.loading, chat.questionEdit], () => { if (active.value && moved()) cancel(); }, { flush: 'sync' });
watch(() => session.me.user?.id, () => { if (active.value) cancel(); }, { flush: 'sync' });
onMounted(() => { window.addEventListener('keydown', onKey); window.addEventListener('pagehide', cancel); });
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey); window.removeEventListener('pagehide', cancel); cancel(); });
defineExpose({ active, state, submit });
</script>

<template>
  <Transition name="voice-row">
  <div v-if="active || error" class="voice-status" role="status" aria-live="polite">
    <span v-if="active" class="voice-dot" aria-hidden="true" />
    <span v-if="state === 'starting'">{{ t('Opening microphone…') }}</span>
    <span v-else-if="state === 'recording'">{{ t('Recording') }} <span aria-hidden="true">{{ elapsed }}</span></span>
    <span v-else-if="state === 'ready'">{{ t('Recording ready · {elapsed}', { elapsed }) }}</span>
    <span v-else-if="state === 'transcribing'">{{ t('Transcribing…') }}</span>
    <VoiceWaveform v-if="state === 'recording'" :stream="live" />
    <span v-if="error" class="voice-error">{{ error }}</span>
    <button v-if="active" type="button" class="icon-btn voice-cancel" :aria-label="t('Discard recording')" :title="t('Discard recording')" @click="cancel"><Icon name="x" /></button>
  </div>
  </Transition>
  <button v-if="offered" type="button" class="icon-btn voice-mic" :aria-label="t('Record voice message')" :title="t('Record voice message')" @click="start"><Icon name="mic" /></button>
</template>
