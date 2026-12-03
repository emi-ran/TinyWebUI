import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api, type ApiError } from '../core/api.ts';
import type { TtsStatusReply, TtsPrepareReply } from '../../../shared/api.ts';

export const useReadAloud = defineStore('read-aloud', () => {
  const status = ref<TtsStatusReply>({ available: false, ready: false, reason: 'Checking read aloud availability.' });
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
    catch { status.value = { available: false, ready: false, reason: 'Read aloud is unavailable.' }; }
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
      let next = getChunk(chunks[0]);
      for (let i = 0; i < chunks.length; i++) {
        const blob = await next;
        if (current !== generation) return;
        if (i + 1 < chunks.length) {
          next = getChunk(chunks[i + 1]);
          // Observe failures while the current chunk is still playing.
          void next.catch(() => {});
        }
        url = URL.createObjectURL(blob);
        audio = new Audio(url);
        await new Promise<void>((resolve, reject) => {
          finishPlayback = resolve;
          audio!.onended = () => resolve();
          audio!.onerror = () => reject(new Error('Audio playback failed.'));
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
      stop(); errorFor.value = id; error.value = err instanceof Error ? err.message : 'Read aloud failed.';
      if ((err as ApiError)?.status && (err as ApiError).status! >= 500) status.value = { available: false, ready: false, reason: error.value };
    }
  }
  return { status, active, phase, error, errorFor, init, stop, toggle };
});
