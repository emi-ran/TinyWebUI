import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { trustedServer } from './trusted-helpers.js';
import { liveRoutes } from '../server/routes/live.ts';
import { createModel, replay } from '../web/src/model/turn_model.ts';
import { createLiveCalls } from '../server/live.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { Store } from '../server/store/index.ts';
import { FEATURE } from '../shared/features.ts';
import { MEMORY_RECALL, MEMORY_SAVE } from '../server/tools/memory_tool.ts';

const seen = [];
let refuseHangups = false;
const provider = createServer(async (req, res) => {
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
  res.writeHead(req.method === 'POST' ? 201 : refuseHangups ? 502 : 200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(req.method === 'POST' ? { id: 'upstream-id', sdp: 'v=0\r\nanswer', expires_at: Math.floor(Date.now() / 1000) + 300 } : { ok: true }));
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;
const t = await trustedServer({ baseUrl: providerUrl, apiKey: 'private-key', liveModel: 'cx/voice' });
test.after(async () => { await t.srv.shutdown(); await new Promise((resolve) => provider.close(resolve)); });
const until = async (check) => { for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10)); };
const alice = t.as({ id: 'live-alice' });
const bob = t.as({ id: 'live-bob' });

test('creates a call with server-owned context and keeps the key private', async () => {
  await t.seedChat({ id: 'live-alice' }, { id: 'voice-chat', content: 'Earlier question' });
  const reply = await alice('/api/live', { method: 'POST', body: { chatId: 'voice-chat', sdp: 'v=0\r\noffer' } });
  assert.equal(reply.status, 201);
  assert.doesNotMatch(JSON.stringify(reply.data), /private-key|upstream-id/);
  const sent = seen.at(-1);
  assert.equal(sent.authorization, 'Bearer private-key');
  assert.equal(sent.url, '/v1/live');
  const sentBody = JSON.parse(sent.body);
  assert.match(sentBody.instructions, /delegate.*checking/i);
  assert.deepEqual({ ...sentBody, instructions: '' }, { sdp: 'v=0\r\noffer', model: 'cx/voice', voice: 'cove', instructions: '', context: [{ role: 'user', text: 'Earlier question' }] });
  assert.equal((await alice('/api/live', { method: 'POST', body: { chatId: 'voice-chat', sdp: 'v=0' } })).status, 429);
  assert.equal((await bob(`/api/live/${reply.data.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await alice(`/api/live/${reply.data.id}`, { method: 'DELETE' })).status, 200);
  await until(() => seen.at(-1).method === 'DELETE');
  assert.equal(seen.at(-1).url, '/v1/live/upstream-id');
});

test('transcripts are owned and replay as normal chat messages', async () => {
  const path = '/api/chats/voice-chat/live-transcript';
  assert.equal((await bob(path, { method: 'POST', body: { role: 'user', text: 'private' } })).status, 404);
  assert.equal((await alice(path, { method: 'POST', body: { role: 'tool', text: 'bad' } })).status, 400);
  assert.equal((await alice(path, { method: 'POST', body: { role: 'user', text: 'spoken' } })).status, 201);
  assert.equal((await alice(path, { method: 'POST', body: { role: 'assistant', text: 'answer' } })).status, 201);
  const chat = (await alice('/api/chats/voice-chat')).data;
  const model = createModel(); replay(model, chat.messages);
  assert.ok(model.items.some((item) => item.kind === 'user' && item.text === 'spoken'));
  assert.ok(model.items.some((item) => item.kind === 'turn' && item.answer === 'answer'));
});

test('context is limited to the latest 50 messages and 16000 characters', async () => {
  const path = '/api/chats/voice-chat/live-transcript';
  for (let i = 0; i < 55; i++) {
    assert.equal((await alice(path, { method: 'POST', body: { role: i % 2 ? 'assistant' : 'user', text: `${i}:` + 'x'.repeat(398) } })).status, 201);
  }
  const reply = await alice('/api/live', { method: 'POST', body: { chatId: 'voice-chat', sdp: 'v=0' } });
  assert.equal(reply.status, 201);
  const context = JSON.parse(seen.at(-1).body).context;
  assert.ok(context.length <= 50);
  assert.ok(context.reduce((total, item) => total + item.text.length, 0) <= 16000);
  assert.match(context.at(-1).text, /^54:/);
  assert.equal((await alice(`/api/live/${reply.data.id}`, { method: 'DELETE' })).status, 200);
});

test('transcripts reject a chat with a text run in progress', async () => {
  const route = liveRoutes({ config: () => ({}), liveCalls: {}, store: { chats: { get: () => ({ id: 'x' }) } }, runs: { isRunning: () => true }, retrieval: {} })[2];
  const req = Readable.from([Buffer.from(JSON.stringify({ role: 'user', text: 'hello' }))]); req.headers = {};
  let status; const res = { req: { headers: {} }, writeHead: (code) => { status = code; }, end() {} };
  await route.handle({ req, res, auth: { userId: 'alice' }, params: ['x'] });
  assert.equal(status, 409);
});

test('call instructions use only visible profile memories when memory is available', async () => {
  const store = new Store(':memory:');
  store.users.ensureOwner('alice');
  const chat = store.chats.create({ id: 'mem' }, 'alice');
  const project = store.projects.create('Private', 'alice');
  store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
  store.memories.save('general fact', 'profile', 'alice');
  store.memories.save('private fact', 'profile', 'alice', { projectId: project.id });
  store.memories.save('private episode', 'episodic', 'alice', { projectId: project.id });
  let instructions = '';
  let offered = [MEMORY_RECALL, MEMORY_SAVE].map(name => ({ function: { name } }));
  const cfg = { ...DEFAULTS, baseUrl: 'http://example.test/v1', model: 'm', liveModel: 'voice', liveInstructions: 'First.', memoryEnabled: true };
  const route = liveRoutes({ config: () => cfg, store, runs: { isRunning: () => false }, retrieval: {}, modelFor: () => 'm', toolsFor: () => offered, instructionsFor: () => null,
    liveCalls: { create: async (_cfg, _owner, _chat, _sdp, _context, _abandoned, text) => { instructions = text; return {}; } } })[0];
  const invoke = async () => {
    const req = Readable.from([Buffer.from(JSON.stringify({ chatId: chat.id, sdp: 'v=0' }))]); req.headers = {};
    const res = { req: { headers: {} }, writableFinished: false, once() {}, off() {}, writeHead() {}, end() {} };
    await route.handle({ req, res, auth: { userId: 'alice', user: { id: 'alice' }, role: null, features: new Set([FEATURE.CHAT, FEATURE.LIVE_VOICE, FEATURE.MEMORY]) } });
  };
  try {
    await invoke();
    assert.ok(instructions.startsWith('First.')); assert.match(instructions, /general fact/); assert.doesNotMatch(instructions, /private fact|episode/);
    store.chats.organize(chat.id, { folder: 'Private' }, 'alice');
    await invoke(); assert.match(instructions, /private fact/); assert.doesNotMatch(instructions, /general fact|episode/);
    offered = []; await invoke(); assert.doesNotMatch(instructions, /private fact|general fact/);
    cfg.liveInstructions = 'x'.repeat(16000); await invoke(); assert.equal(instructions.length, 16000);
  } finally { store.close(); }
});

test('delegation requires chat permission as well as the live voice route feature', async () => {
  const route = liveRoutes({})[3];
  let status, payload;
  const res = { req: { headers: {} }, writeHead: code => { status = code; }, end: data => { payload = JSON.parse(data); } };
  await route.handle({ res, auth: { features: new Set([FEATURE.LIVE_VOICE]) }, params: ['x'] });
  assert.equal(status, 403); assert.equal(payload.feature, FEATURE.CHAT);
});

test('a separate provider never receives the default connection key', async () => {
  const calls = createLiveCalls();
  const call = await calls.create({ ...DEFAULTS, baseUrl: 'http://localhost:1/v1', apiKey: 'other-key', liveBaseUrl: providerUrl, liveModel: 'cx/voice' }, 'separate', 'chat', 'v=0', [], () => false);
  assert.equal(seen.at(-1).authorization, undefined);
  await calls.end(call.id, 'separate');
});

test('an abandoned create closes the upstream call', async () => {
  const calls = createLiveCalls();
  await assert.rejects(calls.create({ ...DEFAULTS, baseUrl: providerUrl, liveModel: 'cx/voice' }, 'abandoned', 'chat', 'v=0', [], () => true));
  await calls.close();
  assert.equal(seen.at(-1).method, 'DELETE');
  assert.equal(seen.at(-1).url, '/v1/live/upstream-id');
});

test('a hang-up the provider refuses still frees the caller, and is retried', async () => {
  refuseHangups = true;
  const calls = createLiveCalls({ retryMs: 5 });
  const config = { ...DEFAULTS, baseUrl: providerUrl, liveModel: 'cx/voice' };
  const call = await calls.create(config, 'stuck', 'chat', 'v=0', [], () => false);
  const before = seen.length;
  const told = calls.end(call.id, 'stuck');
  const next = await calls.create(config, 'stuck', 'chat', 'v=0', [], () => false);
  await told;
  assert.equal(seen.slice(before).filter((request) => request.method === 'DELETE').length, 3);
  refuseHangups = false;
  await calls.end(next.id, 'stuck');
  await calls.close();
});

test('keepalive extends the call for its owner only', async () => {
  const calls = createLiveCalls();
  const call = await calls.create({ ...DEFAULTS, baseUrl: providerUrl, liveModel: 'cx/voice' }, 'pinger', 'chat', 'v=0', [], () => false);
  await assert.rejects(calls.keepalive(call.id, 'someone-else'), { status: 404 });
  const reply = await calls.keepalive(call.id, 'pinger');
  assert.ok(Number.isFinite(reply.expiresAt));
  assert.equal(seen.at(-1).url, '/v1/live/upstream-id/keepalive');
  assert.equal(seen.at(-1).method, 'POST');
  await calls.end(call.id, 'pinger');
  await assert.rejects(calls.keepalive(call.id, 'pinger'), { status: 404 });
});
