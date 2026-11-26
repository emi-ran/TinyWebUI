import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { trustedServer } from './trusted-helpers.js';
import { DEFAULTS } from '../server/config/config.ts';
import { MAX_AUDIO_BYTES, transcribeAudio } from '../server/transcription.ts';
import { transcriptionRoutes } from '../server/routes/transcription.ts';

const requests = [];
let status = 200;
let payload = { text: ' hello ' };
let hold = false;
const pending = [];
const provider = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  requests.push({ url: req.url, authorization: req.headers.authorization, body: Buffer.concat(chunks).toString() });
  if (hold) await new Promise((resolve) => pending.push(resolve));
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(payload));
});
await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;
const { srv, base } = await trustedServer({ baseUrl: providerUrl, apiKey: 'private-provider-key', transcriptionModel: 'cx/transcribe', access: { roles: { user: { features: ['chat', 'attachments', 'transcription'] }, 'attachments-only': { features: ['chat', 'attachments'] }, restricted: { features: ['chat'] } } } });
test.after(async () => { await srv.shutdown(); await new Promise((resolve) => provider.close(resolve)); });
const send = (headers = {}, body = 'audio') => fetch(`${base}/api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm;codecs=opus', 'x-tinysuite-user-id': 'voice-user', ...headers }, body });

test('route requires authentication and the transcription feature', async () => {
  const anonymous = await fetch(`${base}/api/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: 'audio' });
  assert.notEqual(anonymous.status, 200);
  const restricted = await send({ 'x-tinysuite-user-id': 'restricted', 'x-tinysuite-role': 'restricted' });
  assert.equal(restricted.status, 403);
});

test('route enforces content type and size and returns text only', async () => {
  assert.equal((await send({ 'content-type': 'text/plain' })).status, 415);
  assert.equal((await send({}, '')).status, 400);
  const result = await send();
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { text: 'hello' });
  const call = requests.at(-1);
  assert.equal(call.url, '/v1/audio/transcriptions');
  assert.equal(call.authorization, 'Bearer private-provider-key');
  assert.match(call.body, /cx\/transcribe/);
  assert.doesNotMatch(call.body, /name="language"/);
  await assert.rejects(transcribeAudio({ ...DEFAULTS, transcriptionModel: 'm' }, new Uint8Array(MAX_AUDIO_BYTES + 1), 'audio/webm'));
});

test('language is optional and a different origin never receives the fallback key', async () => {
  const cfg = { ...DEFAULTS, baseUrl: 'http://localhost:1/v1', apiKey: 'other-provider-key', transcriptionBaseUrl: providerUrl, transcriptionModel: 'm', transcriptionLanguage: 'tr' };
  assert.equal(await transcribeAudio(cfg, Buffer.from('audio'), 'audio/mp4'), 'hello');
  assert.equal(requests.at(-1).authorization, undefined);
  assert.match(requests.at(-1).body, /name="language"\r\n\r\ntr/);
});
test('route rejects an oversized streamed upload', async () => {
  const result = await send({}, Buffer.alloc(MAX_AUDIO_BYTES + 1));
  assert.equal(result.status, 413);
});

test('per-user concurrency is bounded and slots are released', async () => {
  hold = true;
  const first = send();
  const second = send();
  while (pending.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await send()).status, 429);
  hold = false;
  for (const release of pending.splice(0)) release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
  assert.equal((await send()).status, 200);
});

test('client cancellation aborts an in-flight provider request', async () => {
  hold = true;
  const controller = new AbortController();
  const request = transcribeAudio({ ...DEFAULTS, baseUrl: providerUrl, transcriptionModel: 'm' }, Buffer.from('audio'), 'audio/webm', controller.signal);
  while (!pending.length) await new Promise((resolve) => setTimeout(resolve, 5));
  const logs = [];
  const oldError = console.error;
  console.error = (line) => logs.push(line);
  try {
    controller.abort();
    await assert.rejects(request, /Transcription failed/);
    assert.equal(logs.length, 0);
  } finally { console.error = oldError; }
  hold = false;
  for (const release of pending.splice(0)) release();
});

test('provider redirects are rejected rather than followed with a key', async () => {
  const redirect = createServer((_req, res) => { res.writeHead(302, { location: providerUrl }); res.end(); });
  await new Promise((resolve) => redirect.listen(0, '127.0.0.1', resolve));
  try {
    const cfg = { ...DEFAULTS, baseUrl: `http://127.0.0.1:${redirect.address().port}`, apiKey: 'secret', transcriptionModel: 'm' };
    const before = requests.length;
    await assert.rejects(transcribeAudio(cfg, Buffer.from('audio'), 'audio/webm'), /Transcription failed/);
    assert.equal(requests.length, before);
  } finally { await new Promise((resolve) => redirect.close(resolve)); }
});


test('provider failures and invalid replies do not leak body or credentials', async () => {
  status = 500; payload = { error: 'private-provider-key provider-secret' };
  const result = await send();
  assert.equal(result.status, 502);
  assert.deepEqual(await result.json(), { error: 'Transcription failed.' });
  status = 200; payload = { text: 123 };
  assert.equal((await send()).status, 502);
  payload = { text: ' hello ' };
});

test('the size limit holds while reading a body with no length header', async () => {
  const route = transcriptionRoutes({ config: () => ({ ...DEFAULTS, transcriptionModel: 'm', baseUrl: providerUrl }) })[0];
  const before = requests.length;
  const chunk = Buffer.alloc(1024 * 1024, 1);
  const req = Readable.from((async function* () { for (let i = 0; i < 26; i++) yield chunk; })());
  req.headers = { 'content-type': 'audio/webm' };
  const res = { once() {}, off() {}, writableFinished: false, destroyed: false };
  await assert.rejects(route.handle({ req, res, auth: { userId: 'voice-user' } }), (error) => error.status === 413);
  assert.equal(requests.length, before);
});

test('an audio attachment is transcribed and the recording itself is not kept', async () => {
  const body = JSON.stringify({ filename: 'memo.webm', mime: 'audio/webm', dataBase64: Buffer.from('audio').toString('base64') });
  const attach = (role) => fetch(`${base}/api/chats/voice-chat/documents`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tinysuite-user-id': 'voice-user', 'x-tinysuite-role': role }, body });
  const refused = await attach('attachments-only');
  assert.equal(refused.status, 403);
  assert.equal((await refused.json()).feature, 'transcription');
  const before = requests.length;
  const result = await attach('user');
  const text = await result.text();
  assert.equal(result.status, 200);
  assert.equal(requests.length, before + 1);
  assert.match(text, /memo\.webm/);
  assert.doesNotMatch(text, /YXVkaW8=/);
});
