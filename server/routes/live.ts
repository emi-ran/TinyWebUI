import { FEATURE } from '../../shared/features.ts';
import { visibleVoiceMessage, wrapVoiceMessage, escapeVoiceMessage } from '../../shared/voice_note.ts';
import { splitAttachmentNotes } from '../../shared/attachment_note.ts';
import { CORPUS } from '../store/index.ts';
import { ORIGIN } from '../../shared/origins.ts';
import { json, readJson } from '../http.ts';
import { LiveError } from '../live.ts';
import type { Route, RouteDeps } from './types.ts';

export function liveRoutes({ config, liveCalls, runs, store, retrieval }: Pick<RouteDeps, 'config' | 'liveCalls' | 'runs' | 'store' | 'retrieval'>): Route[] {
  return [
    { method: 'POST', path: /^\/api\/live$/, feature: FEATURE.LIVE_VOICE, handle: async ({ req, res, auth }) => {
      const body = await readJson(req, 256 * 1024);
      if (Object.keys(body).some((key) => key !== 'sdp' && key !== 'chatId') || typeof body.sdp !== 'string' || !body.sdp.startsWith('v=0') || (body.chatId !== null && body.chatId !== undefined && typeof body.chatId !== 'string')) return json(res, 400, { error: 'Invalid voice request.' });
      if (!config().liveModel.trim()) return json(res, 503, { error: 'Live voice is not configured.' });
      let chat = typeof body.chatId === 'string' ? store.chats.get(body.chatId, auth.userId) : null;
      if (typeof body.chatId === 'string' && !chat) return json(res, 404, { error: 'no such chat' });
      if (chat && runs.isRunning(chat.id)) return json(res, 409, { error: 'that chat is still working; stop it first' });
      const created = !chat;
      if (!chat) chat = store.chats.create({}, auth.userId);
      if (!chat) return json(res, 500, { error: 'Could not create chat.' });
      const context: { role: 'user' | 'assistant'; text: string }[] = [];
      let remaining = 16000;
      for (const row of store.messages.list(chat.id).reverse()) {
        if ((row.role !== 'user' && row.role !== 'assistant') || !row.content || row.tool_calls_json) continue;
        const text = visibleVoiceMessage(splitAttachmentNotes(row.content).text).slice(-remaining);
        if (!text) continue;
        context.unshift({ role: row.role, text });
        remaining -= text.length;
        if (!remaining || context.length === 50) break;
      }
      let abandoned = false;
      const abort = () => { if (!res.writableFinished) abandoned = true; };
      req.once('aborted', abort); res.once('close', abort);
      try {
        const result = await liveCalls.create(config(), auth.userId, chat.id, body.sdp, context, () => abandoned);
        if (!abandoned) json(res, 201, result);
      } catch (error) {
        // A call that never started leaves no empty chat behind.
        if (created && !store.messages.nextSeq(chat.id)) store.chats.delete(chat.id, auth.userId);
        if (!abandoned) json(res, error instanceof LiveError ? error.status : 502, { error: error instanceof LiveError ? error.message : 'Voice conversation failed.' });
      } finally { req.off('aborted', abort); res.off('close', abort); }
    } },
    { method: 'DELETE', path: /^\/api\/live\/([\w.-]+)$/, feature: FEATURE.LIVE_VOICE, handle: async ({ res, auth, params: [id] }) => {
      // Not awaited: the call is over for this person whatever the provider answers.
      try { void liveCalls.end(id, auth.userId); return json(res, 200, { ok: true }); }
      catch (error) { return json(res, error instanceof LiveError ? error.status : 502, { error: error instanceof LiveError ? error.message : 'Could not end voice conversation.' }); }
    } },
    { method: 'POST', path: /^\/api\/chats\/([\w.-]+)\/live-transcript$/, feature: FEATURE.LIVE_VOICE, handle: async ({ req, res, auth, params: [id] }) => {
      const body = await readJson(req, 64 * 1024);
      if ((body.role !== 'user' && body.role !== 'assistant') || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 16000) return json(res, 400, { error: 'Invalid voice transcript.' });
      if (!store.chats.get(id, auth.userId)) return json(res, 404, { error: 'no such chat' });
      if (runs.isRunning(id)) return json(res, 409, { error: 'that chat is still working; stop it first' });
      const content = body.role === 'user' ? (body.typed === true ? escapeVoiceMessage(body.text) : wrapVoiceMessage(body.text)) : body.text;
      const first = store.messages.nextSeq(id) === 0;
      const seq = store.messages.add(id, { role: body.role, content, ...(body.role === 'assistant' ? { origin: { type: ORIGIN.VOICE } } : {}) });
      store.chats.touch(id, first && body.role === 'user' ? { title: body.text.trim().slice(0, 60) } : {});
      retrieval.ingest(CORPUS.CHATS, id).catch(() => {});
      return json(res, 201, { seq });
    } }
  ];
}
