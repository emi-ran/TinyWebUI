import { defaultModel, effectiveConfig } from './config/models.ts';
import type { Config } from './config/config.ts';

export class SpeechError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status; } }
function connection(config: Config): { endpoint: URL; key: string } {
  if (!config.speechModel.trim()) throw new SpeechError('Read aloud model is not configured.', 503);
  const fallback = effectiveConfig(config, defaultModel(config));
  const base = config.speechBaseUrl.trim() || fallback.baseUrl;
  let endpoint: URL;
  try {
    endpoint = new URL(base.replace(/\/+$/, '') + '/audio/speech');
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error();
  } catch { throw new SpeechError('Read aloud endpoint is not configured.', 503); }
  let key = config.speechApiKey.trim();
  if (!key && fallback.apiKey && fallback.baseUrl) {
    try { if (new URL(fallback.baseUrl).origin === endpoint.origin) key = fallback.apiKey; } catch { /* separate endpoints need their own key */ }
  }
  if (!key) throw new SpeechError('Read aloud API key is not configured.', 503);
  return { endpoint, key };
}
export function speechStatus(config: Config): { available: boolean; ready: boolean; reason: string } {
  try { connection(config); return { available: true, ready: true, reason: '' }; }
  catch (error) { return { available: false, ready: false, reason: error instanceof SpeechError ? error.message : 'Read aloud is unavailable.' }; }
}
export function audioType(bytes: Uint8Array, supplied: string | null): string {
  const head = Buffer.from(bytes.subarray(0, 12));
  const type = supplied?.split(';', 1)[0].trim().toLowerCase();
  if (type && type !== 'application/octet-stream' && type !== 'binary/octet-stream') return supplied!;
  if (head.subarray(0, 4).toString() === 'RIFF') return 'audio/wav';
  if (head.subarray(0, 3).toString() === 'ID3' || (head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0)) return 'audio/mpeg';
  if (head.subarray(0, 4).toString() === 'OggS') return 'audio/ogg';
  if (head.subarray(0, 4).toString() === 'fLaC') return 'audio/flac';
  if (head.subarray(4, 8).toString() === 'ftyp') return 'audio/mp4';
  return supplied || 'application/octet-stream';
}
export async function synthesizeSpeech(config: Config, text: string, signal?: AbortSignal, timeoutMs = 120_000): Promise<{ audio: Buffer; type: string }> {
  const { endpoint, key } = connection(config);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: config.speechModel.trim(), input: text }), redirect: 'error', signal: combined });
    if (!response.ok) throw new SpeechError(response.status === 401 || response.status === 403 ? 'Speech provider rejected the API key.' : `Speech provider returned HTTP ${response.status}.`, 502);
    if (!response.body) throw new SpeechError('Speech provider returned no audio.', 502);
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 25 * 1024 * 1024) throw new SpeechError('Speech provider response is too large.', 502);
        parts.push(value);
      }
    } catch (error) { await reader.cancel().catch(() => {}); throw error; }
    finally { reader.releaseLock(); }
    if (!size) throw new SpeechError('Speech provider returned no audio.', 502);
    const audio = Buffer.concat(parts, size);
    return { audio, type: audioType(audio, response.headers.get('content-type')) };
  } catch (error) {
    if (timeout.aborted) throw new SpeechError('Speech provider timed out.', 504);
    if (signal?.aborted) throw new SpeechError('Speech request cancelled.', 499);
    if (error instanceof SpeechError) throw error;
    throw new SpeechError('Speech provider could not be reached.', 502);
  }
}
