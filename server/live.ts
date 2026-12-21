import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultModel, effectiveConfig } from './config/models.ts';
import { diagnosticContext, outageLogger, transportReason } from './provider_diagnostics.ts';
import type { Config } from './config/config.ts';
import type { Scope } from './store/scope.ts';

type Context = { role: 'user' | 'assistant'; text: string }[];
type Call = { id: string; upstreamId: string; endpoint: URL; key: string; owner: Scope; chatId: string; expiresAt: number; timer?: NodeJS.Timeout };
const outage = outageLogger('live');
const LIMIT = 256 * 1024;
const HANGUP_ATTEMPTS = 3;
// Longest a call may be kept alive, whatever the provider says.
const MAX_CALL_SECONDS = 7200;

export class LiveError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function readReply(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('empty response');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > LIMIT) throw new Error('response too large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

export function createLiveCalls({ retryMs = 3000 } = {}) {
  const calls = new Map<string, Call>();
  const owners = new Set<Scope>();
  const pending = new Set<Promise<void>>();
  const stop = new AbortController();
  async function hangup(call: Call) {
    const url = new URL(`${call.endpoint.href.replace(/\/$/, '')}/${encodeURIComponent(call.upstreamId)}`);
    let reason: string;
    try {
      const response = await fetch(url, { method: 'DELETE', headers: call.key ? { authorization: `Bearer ${call.key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      await response.body?.cancel();
      if (response.ok || response.status === 404) return true;
      reason = `HTTP ${response.status}`;
    } catch (error) { reason = transportReason(error); }
    outage.failure(`Live provider hangup failed; ${diagnosticContext(url, '', [call.key])}: ${reason}`);
    return false;
  }
  // The caller is let go at once: a provider that cannot hang up must not hold them in
  // this call, or keep them from the next one. Telling it is retried behind their back.
  function release(call: Call): Promise<void> {
    if (calls.get(call.id) !== call) return Promise.resolve();
    clearTimeout(call.timer); calls.delete(call.id); owners.delete(call.owner);
    const done: Promise<void> = (async () => {
      for (let attempt = 1; !await hangup(call) && attempt < HANGUP_ATTEMPTS && !stop.signal.aborted; attempt++) {
        await delay(retryMs, undefined, { signal: stop.signal }).catch(() => {});
      }
    })().finally(() => pending.delete(done));
    pending.add(done);
    return done;
  }
  return {
    owns(id: string, owner: Scope, chatId: string) {
      const call = calls.get(id);
      return Boolean(call && call.owner === owner && call.chatId === chatId);
    },
    async create(config: Config, owner: Scope, chatId: string, sdp: string, context: Context, abandoned: () => boolean, instructions = config.liveInstructions) {
      if (stop.signal.aborted || owners.has(owner)) throw new LiveError(429, 'A voice conversation is already active.');
      if (!config.liveModel.trim()) throw new LiveError(503, 'Live voice is not configured.');
      // Providers name voices in lower case; a typed "Cove" means "cove".
      const voice = config.liveVoice.trim().toLowerCase();
      if (!/^[a-z]{2,32}$/.test(voice) || config.liveInstructions.length > 16000) throw new LiveError(503, 'Live voice settings are invalid.');
      const fallback = effectiveConfig(config, defaultModel(config));
      let endpoint: URL;
      try {
        endpoint = new URL((config.liveBaseUrl.trim() || fallback.baseUrl).replace(/\/+$/, '') + '/live');
        if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error();
      } catch { throw new LiveError(503, 'Live voice is not configured.'); }
      let key = config.liveApiKey.trim();
      if (!key && fallback.apiKey && fallback.baseUrl) {
        try { if (new URL(fallback.baseUrl).origin === endpoint.origin) key = fallback.apiKey; } catch { /* no safe fallback */ }
      }
      const body = JSON.stringify({ sdp, model: config.liveModel.trim(), voice, instructions, context });
      if (Buffer.byteLength(body) > LIMIT) throw new LiveError(413, 'Voice request is too large.');
      owners.add(owner);
      let finished!: () => void;
      const settled = new Promise<void>((resolve) => { finished = resolve; });
      pending.add(settled);
      let retained = false;
      try {
        const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body, redirect: 'error', signal: AbortSignal.timeout(30_000) });
        if (!response.ok) {
          await response.body?.cancel();
          outage.failure(`Live provider failed; ${diagnosticContext(endpoint, config.liveModel, [key])}: HTTP ${response.status}`);
          throw new LiveError([403, 429].includes(response.status) ? response.status : 502, 'Voice provider could not start the conversation.');
        }
        const data = await readReply(response);
        if (!data || typeof data !== 'object' || !('id' in data) || typeof data.id !== 'string' || !data.id || data.id.length > 256 || !('sdp' in data) || typeof data.sdp !== 'string' || !data.sdp.startsWith('v=0') || !('expires_at' in data) || typeof data.expires_at !== 'number' || !Number.isFinite(data.expires_at)) throw new Error('invalid response');
        const call: Call = { id: randomUUID(), upstreamId: data.id, endpoint, key, owner, chatId, expiresAt: Math.min(data.expires_at, Math.floor(Date.now() / 1000) + MAX_CALL_SECONDS) };
        calls.set(call.id, call); retained = true;
        call.timer = setTimeout(() => { void release(call); }, Math.max(0, call.expiresAt * 1000 - Date.now()));
        call.timer.unref();
        if (abandoned() || stop.signal.aborted) { void release(call); throw new LiveError(499, 'Voice conversation was cancelled.'); }
        outage.recovery();
        return { id: call.id, chatId, sdp: data.sdp, expiresAt: call.expiresAt };
      } catch (error) {
        if (error instanceof LiveError) throw error;
        outage.failure(`Live provider failed; ${diagnosticContext(endpoint, config.liveModel, [key])}: ${transportReason(error)}`);
        throw new LiveError(502, 'Voice provider could not start the conversation.');
      } finally { if (!retained) owners.delete(owner); pending.delete(settled); finished(); }
    },
    /** Asks the provider to extend the call. A call nobody extends ends at its expiry, so a tab that went away does not hold it. */
    async keepalive(id: string, owner: Scope) {
      const call = calls.get(id);
      if (!call || call.owner !== owner) throw new LiveError(404, 'Voice conversation not found.');
      const url = new URL(`${call.endpoint.href.replace(/\/$/, '')}/${encodeURIComponent(call.upstreamId)}/keepalive`);
      let expiresAt: number;
      try {
        const response = await fetch(url, { method: 'POST', headers: call.key ? { authorization: `Bearer ${call.key}` } : {}, redirect: 'error', signal: AbortSignal.timeout(10_000) });
        if (!response.ok) { await response.body?.cancel(); throw new LiveError(response.status === 404 ? 404 : 502, 'Voice keepalive failed.'); }
        const data = await readReply(response);
        if (!data || typeof data !== 'object' || !('expires_at' in data) || typeof data.expires_at !== 'number' || !Number.isFinite(data.expires_at)) throw new Error('invalid response');
        expiresAt = data.expires_at;
      } catch (error) {
        if (error instanceof LiveError) throw error;
        outage.failure(`Live provider keepalive failed; ${diagnosticContext(url, '', [call.key])}: ${transportReason(error)}`);
        throw new LiveError(502, 'Voice keepalive failed.');
      }
      if (calls.get(call.id) !== call) throw new LiveError(404, 'Voice conversation not found.');
      call.expiresAt = Math.min(Math.max(call.expiresAt, expiresAt), Math.floor(Date.now() / 1000) + MAX_CALL_SECONDS);
      clearTimeout(call.timer);
      call.timer = setTimeout(() => { void release(call); }, Math.max(0, call.expiresAt * 1000 - Date.now()));
      call.timer.unref();
      return { expiresAt: call.expiresAt };
    },
    /** Throws at once for a call that is not the owner's; resolves when the provider has been told, or given up on. */
    end(id: string, owner: Scope) {
      const call = calls.get(id);
      if (!call || call.owner !== owner) throw new LiveError(404, 'Voice conversation not found.');
      return release(call);
    },
    async close() {
      stop.abort();
      await Promise.allSettled([...pending]);
      await Promise.allSettled([...calls.values()].map(release));
    }
  };
}
export type LiveCalls = ReturnType<typeof createLiveCalls>;
