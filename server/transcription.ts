import { diagnosticContext, httpReason, outageLogger, transportReason } from './provider_diagnostics.ts';
import type { Config } from './config/config.ts';
import { defaultModel, effectiveConfig } from './config/models.ts';
import type { Scope } from './store/scope.ts';

export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const outage = outageLogger('transcription');
const MAX_REPLY_BYTES = 1024 * 1024;
const AUDIO_EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
  'audio/ogg': 'ogg', 'audio/opus': 'opus', 'audio/flac': 'flac',
  'audio/x-flac': 'flac', 'audio/aac': 'aac', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a'
};

const mediaType = (mime: string): string => mime.split(';', 1)[0].trim().toLowerCase();
export function isAudioMime(mime: string): boolean { return Object.hasOwn(AUDIO_EXTENSIONS, mediaType(mime)); }

const activeTranscriptions = new Map<Scope, number>();

/** Reserve a user's slot before reading audio; release it in a finally block. */
export function acquireTranscription(userId: Scope): (() => void) | null {
  const count = activeTranscriptions.get(userId) || 0;
  if (count >= 2) return null;
  activeTranscriptions.set(userId, count + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = (activeTranscriptions.get(userId) || 1) - 1;
    if (remaining) activeTranscriptions.set(userId, remaining); else activeTranscriptions.delete(userId);
  };
}

/** Provider errors and response bodies are deliberately never exposed to callers. */
export async function transcribeAudio(config: Config, audio: Uint8Array, mime: string, signal?: AbortSignal): Promise<string> {
  const type = mediaType(mime);
  if (!isAudioMime(mime) || !audio.byteLength || audio.byteLength > MAX_AUDIO_BYTES) throw new Error('Invalid audio.');
  if (!config.transcriptionModel.trim()) throw new Error('Transcription is not configured.');
  const fallback = effectiveConfig(config, defaultModel(config));
  const base = config.transcriptionBaseUrl.trim() || fallback.baseUrl;
  let endpoint: URL;
  try {
    endpoint = new URL(base.replace(/\/+$/, '') + '/audio/transcriptions');
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error();
  } catch { throw new Error('Transcription is not configured.'); }
  let key = config.transcriptionApiKey.trim();
  if (!key && fallback.apiKey && fallback.baseUrl) {
    try { if (new URL(fallback.baseUrl).origin === endpoint.origin) key = fallback.apiKey; } catch { /* no safe fallback */ }
  }
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type }), `audio.${AUDIO_EXTENSIONS[type]}`);
  form.append('model', config.transcriptionModel.trim());
  form.append('response_format', 'json');
  if (config.transcriptionLanguage.trim()) form.append('language', config.transcriptionLanguage.trim());
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000);
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: key ? { authorization: `Bearer ${key}` } : {}, body: form, redirect: 'error', signal: combined });
    if (!response.ok) throw new Error(await httpReason(response, [key]));
    if (!response.body) throw new Error('empty response');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_REPLY_BYTES) throw new Error('response too large');
        chunks.push(value);
      }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    let result: unknown;
    try { result = JSON.parse(Buffer.concat(chunks, size).toString('utf8')); } catch { throw new Error('invalid JSON'); }
    if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string' || !result.text.trim()) throw new Error('invalid response: missing text');
    outage.recovery();
    return result.text.trim();
  } catch (error) {
    const safe = error instanceof Error && /^(HTTP \d+|empty response|response too large|invalid JSON|invalid response:)/.test(error.message) ? error.message : transportReason(error);
    if (!signal?.aborted || combined.reason?.name === 'TimeoutError') outage.failure(`Transcription provider failed; ${diagnosticContext(endpoint, config.transcriptionModel, [key])}: ${safe}`);
    throw new Error('Transcription failed.');
  }
}
