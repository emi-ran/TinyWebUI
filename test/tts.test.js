import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { DEFAULTS, publicConfig, redactSecrets } from '../server/config/config.ts';
import { ttsRoutes, MAX_TTS_TEXT } from '../server/routes/tts.ts';
import { audioType, speechStatus, synthesizeSpeech } from '../server/speech.ts';

const secret = 'private-speech-key';
const config = { ...DEFAULTS, speechModel: 'cx/speak', speechBaseUrl: 'https://provider.example/v1', speechApiKey: secret };
async function invoke(path, text, cfg = config) {
  const method = text === undefined ? 'GET' : 'POST';
  const req = Readable.from(text === undefined ? [] : [Buffer.from(JSON.stringify({ text }))]);
  req.headers = {};
  const res = new EventEmitter();
  res.req = req; res.destroyed = false; res.writableFinished = false;
  res.writeHead = (status, headers) => { res.status = status; res.headers = headers; };
  res.end = body => { res.body = body; res.writableFinished = true; };
  const route = ttsRoutes(() => cfg).find(r => r.method === method && r.path.test(path));
  try { await route.handle({ req, res, auth: {}, url: new URL(path, 'http://local'), params: [] }); }
  catch (err) { res.status = err.status || 500; res.body = JSON.stringify({ error: err.message }); }
  return res;
}
test('cloud speech passes audio and type through and safely inherits the chat key', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (url, opts) => {
      assert.equal(url.toString(), 'https://provider.example/v1/audio/speech');
      assert.equal(opts.headers.authorization, `Bearer ${secret}`);
      assert.deepEqual(JSON.parse(opts.body), { model: 'cx/speak', input: 'Merhaba.' });
      return new Response(Buffer.from('RIFFdata'), { headers: { 'content-type': 'audio/wav' } });
    };
    const res = await invoke('/api/tts', 'Merhaba.');
    assert.equal(res.status, 200); assert.equal(res.headers['content-type'], 'audio/wav');
    assert.equal(res.body.toString(), 'RIFFdata');
    const inherited = { ...config, speechApiKey: '', baseUrl: config.speechBaseUrl, apiKey: secret };
    assert.equal(speechStatus(inherited).available, true);
    assert.equal(speechStatus({ ...inherited, speechBaseUrl: 'https://other.example/v1' }).available, false);
    for (const [bytes, type] of [['RIFFxxxx', 'audio/wav'], ['ID3xxxx', 'audio/mpeg'], ['OggSxxxx', 'audio/ogg'], ['fLaCxxxx', 'audio/flac'], ['0000ftyp', 'audio/mp4']]) assert.equal(audioType(Buffer.from(bytes), null), type);
  } finally { globalThis.fetch = original; }
});

test('unavailable, upstream errors, timeout and input limits do not expose the key', async () => {
  const original = globalThis.fetch;
  const logs = [];
  const originalError = console.error, originalWarn = console.warn;
  console.error = console.warn = (...args) => logs.push(args.join(' '));
  try {
    assert.equal(speechStatus({ ...config, speechModel: '' }).available, false);
    assert.equal(speechStatus({ ...config, speechApiKey: '' }).available, false);
    assert.equal((await invoke('/api/tts/status', undefined, { ...config, speechModel: '' })).status, 200);
    assert.equal((await invoke('/api/tts', 'Merhaba', { ...config, speechModel: '' })).status, 503);
    assert.equal((await invoke('/api/tts/prepare', 'a'.repeat(MAX_TTS_TEXT + 1))).status, 413);
    assert.equal((await invoke('/api/tts/prepare', '`code` https://example.com')).status, 400);
    for (const status of [401, 500]) {
      globalThis.fetch = async () => new Response(secret, { status });
      const res = await invoke('/api/tts', 'Merhaba');
      assert.equal(res.status, 502);
      assert.match(String(res.body), status === 401 ? /rejected/ : /HTTP 500/);
      assert.ok(!String(res.body).includes(secret));
    }
    globalThis.fetch = async (_url, opts) => new Promise((_resolve, reject) => opts.signal.addEventListener('abort', () => reject(new Error(secret)), { once: true }));
    await assert.rejects(synthesizeSpeech(config, 'Merhaba', undefined, 10), err => err.status === 504 && !err.message.includes(secret));
    assert.ok(!JSON.stringify(publicConfig(config)).includes(secret));
    assert.ok(!JSON.stringify(redactSecrets({ speechApiKey: secret })).includes(secret));
    assert.ok(!logs.join(' ').includes(secret));
  } finally { globalThis.fetch = original; console.error = originalError; console.warn = originalWarn; }
});
