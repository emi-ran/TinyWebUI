import { FEATURE } from '../../shared/features.ts';
import { HttpError, json, readJson } from '../http.ts';
import { speakableText, speechChunks } from '../tts_text.ts';
import { SpeechError, speechStatus, synthesizeSpeech } from '../speech.ts';
import type { Config } from '../config/config.ts';
import type { Route } from './types.ts';

export const MAX_TTS_TEXT = 12000;
const CHUNK_LIMIT = 300;
export function ttsRoutes(config: () => Config): Route[] {
  return [
    { method: 'GET', path: /^\/api\/tts\/status$/, feature: FEATURE.READ_ALOUD, handle: ({ res }) => json(res, 200, speechStatus(config())) },
    { method: 'POST', path: /^\/api\/tts\/prepare$/, feature: FEATURE.READ_ALOUD, handle: async ({ req, res }) => {
      const body = await readJson(req, 100_000);
      if (typeof body.text !== 'string') throw new HttpError(400, 'Text is required.');
      if (body.text.length > MAX_TTS_TEXT) throw new HttpError(413, `Text exceeds ${MAX_TTS_TEXT} characters.`);
      const text = speakableText(body.text);
      if (!text || !/[\p{L}\p{N}]/u.test(text)) return json(res, 400, { error: 'Nothing speakable in this answer.' });
      json(res, 200, { chunks: speechChunks(text, CHUNK_LIMIT) });
    } },
    { method: 'POST', path: /^\/api\/tts$/, feature: FEATURE.READ_ALOUD, handle: async ({ req, res }) => {
      const body = await readJson(req, 4096);
      if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'Text is required.');
      if (body.text.length > CHUNK_LIMIT) throw new HttpError(413, 'Speech chunk is too long.');
      const text = speakableText(body.text);
      if (!/[\p{L}\p{N}]/u.test(text)) return json(res, 400, { error: 'Nothing speakable in this answer.' });
      const controller = new AbortController();
      const close = () => { if (!res.writableFinished) controller.abort(); };
      res.once('close', close);
      try {
        const result = await synthesizeSpeech(config(), text, controller.signal);
        if (!controller.signal.aborted) { res.writeHead(200, { 'content-type': result.type, 'content-length': result.audio.length, 'cache-control': 'no-store' }); res.end(result.audio); }
      } catch (error) {
        if (!res.destroyed && !controller.signal.aborted) json(res, error instanceof SpeechError ? error.status : 502, { error: error instanceof SpeechError ? error.message : 'Speech generation failed.' });
      } finally { res.off('close', close); }
    } }
  ];
}
