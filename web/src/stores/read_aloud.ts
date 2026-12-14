import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api, type ApiError } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import type { TtsStatusReply, TtsPrepareReply } from '../../../shared/api.ts';

// How many chunks are being generated at once, counting the one playing.
const AHEAD = 3;

export const useReadAloud = defineStore('read-aloud', () => {
  const status = ref<TtsStatusReply>({ available: false, ready: false, reason: t('Checking read aloud availability.') });
  const active = ref<string | null>(null);
  const phase = ref<'idle' | 'loading' | 'playing'>('idle');
  const error = ref('');
  const errorFor = ref<string | null>(null);
  let controller: AbortController | null = null;
  let audio: HTMLAudioElement | null = null;
  let url = '';
  let finishPlayback: (() => void) | null = null;
  let generation = 0;
  async function init() {
    try { status.value = await api.get<TtsStatusReply>('/api/tts/status'); }
    catch { status.value = { available: false, ready: false, reason: t('Read aloud is unavailable.') }; }
  }
  function stop() {
    generation++;
    controller?.abort(); controller = null;
    if (audio) { audio.pause(); audio.src = ''; audio = null; }
    if (url) { URL.revokeObjectURL(url); url = ''; }
    finishPlayback?.(); finishPlayback = null;
    active.value = null; phase.value = 'idle';
  }
  async function toggle(id: string, text: string) {
    if (active.value === id) { stop(); return; }
    stop(); error.value = ''; errorFor.value = null;
    const current = generation;
    active.value = id; phase.value = 'loading';
    const ctrl = new AbortController(); controller = ctrl;
    try {
      const { chunks } = await api.post<TtsPrepareReply>('/api/tts/prepare', { text }, { signal: ctrl.signal });
      const getChunk = (chunk: string) => api.postBlob('/api/tts', { text: chunk }, { signal: ctrl.signal });
      // Keep a few chunks in flight ahead of the one playing, so the next is
      // ready when this one ends instead of starting to render only then.
      const jobs: Promise<Blob>[] = [];
      const start = (i: number) => {
        if (i >= chunks.length || i < jobs.length) return;
        jobs[i] = getChunk(chunks[i]);
        // Observe failures while an earlier chunk is still playing.
        void jobs[i].catch(() => {});
      };
      for (let i = 0; i < Math.min(AHEAD, chunks.length); i++) start(i);
      for (let i = 0; i < chunks.length; i++) {
        const blob = await jobs[i];
        if (current !== generation) return;
        start(i + AHEAD);
        url = URL.createObjectURL(blob);
        audio = new Audio(url);
        await new Promise<void>((resolve, reject) => {
          finishPlayback = resolve;
          audio!.onended = () => resolve();
          audio!.onerror = () => reject(new Error(t('Audio playback failed.')));
          audio!.play().then(() => { if (current === generation) phase.value = 'playing'; }, reject);
        });
        if (current !== generation) return;
        finishPlayback = null;
        URL.revokeObjectURL(url); url = ''; audio = null;
        if (i + 1 < chunks.length) phase.value = 'loading';
      }
      if (current === generation) stop();
    } catch (err) {
      if (current !== generation) return;
      stop(); errorFor.value = id; error.value = err instanceof Error ? err.message : t('Read aloud failed.');
      if ((err as ApiError)?.status && (err as ApiError).status! >= 500) status.value = { available: false, ready: false, reason: error.value };
    }
  }
  return { status, active, phase, error, errorFor, init, stop, toggle };
});
