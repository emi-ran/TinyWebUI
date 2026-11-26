import { FEATURE } from '../../shared/features.ts';
import { HttpError, json } from '../http.ts';
import { acquireTranscription, isAudioMime, MAX_AUDIO_BYTES, transcribeAudio } from '../transcription.ts';
import type { Route, RouteDeps } from './types.ts';

export function transcriptionRoutes({ config }: Pick<RouteDeps, 'config'>): Route[] {
  return [{ method: 'POST', path: /^\/api\/transcribe$/, feature: FEATURE.TRANSCRIPTION, handle: async ({ req, res, auth }) => {
    const mime = req.headers['content-type'] || '';
    if (!isAudioMime(mime)) return json(res, 415, { error: 'Unsupported audio type.' });
    if (!config().transcriptionModel.trim()) return json(res, 503, { error: 'Transcription is not configured.' });
    if (Number(req.headers['content-length']) > MAX_AUDIO_BYTES) throw new HttpError(413, 'Audio is too large.');
    const release = acquireTranscription(auth.userId);
    if (!release) return json(res, 429, { error: 'Too many transcription requests.' });
    const controller = new AbortController();
    const abort = () => controller.abort();
    const close = () => { if (!res.writableFinished) abort(); };
    req.once('aborted', abort);
    res.once('close', close);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); if (!req.complete) req.destroy(); }, 120_000);
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_AUDIO_BYTES) throw new HttpError(413, 'Audio is too large.');
        chunks.push(chunk);
      }
      if (!size) return json(res, 400, { error: 'Audio is empty.' });
      const text = await transcribeAudio(config(), Buffer.concat(chunks, size), mime, controller.signal);
      if (!controller.signal.aborted) json(res, 200, { text });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (!res.destroyed && (!controller.signal.aborted || timedOut)) json(res, timedOut ? 504 : 502, { error: timedOut ? 'Transcription timed out.' : 'Transcription failed.' });
    } finally {
      clearTimeout(timer);
      req.off('aborted', abort);
      res.off('close', close);
      release();
    }
  } }];
}
