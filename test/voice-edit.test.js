// A dictated question, once rewritten, retried or shared, is the same kind of
// message as one sent by voice: its stored text carries the voice note exactly
// once, and fork, export and search read it back as the visible text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { trustedServer } from './trusted-helpers.js';
import { escapeVoiceMessage, isVoiceMessage, wrapVoiceMessage } from '../shared/voice_note.ts';

let reply = 'answer';
const fake = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

// Speech is allowed for admins only: the default `user` role here has no transcription.
const { srv, base, as, seedChat } = await trustedServer({
  baseUrl: `http://127.0.0.1:${fake.address().port}/v1`,
  model: 'fake-model',
  access: { roles: { user: { features: ['chat', 'search'] } }, bootstrapAdmins: [] }
});
test.after(() => { srv.shutdown(); fake.close(); });

const BOSS = { id: 'sub-boss', role: 'admin' };
const PLAIN = { id: 'sub-plain' };
const admin = as(BOSS);
const plain = as(PLAIN);
const HEADERS = { 'x-tinysuite-user-id': 'sub-boss', 'x-tinysuite-role': 'admin' };

async function firstSeq(who, id) {
  return (await who(`/api/chats/${id}`)).data.messages[0].seq;
}

/** An edit starts a run and returns straight away, so settle before reading. */
async function settled(who, id) {
  for (let i = 0; i < 200; i++) {
    const { data } = await who(`/api/chats/${id}`);
    if (!data.running) return data;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('the turn never finished');
}

const edit = (who, id, body) => who(`/api/chats/${id}/edit`, { method: 'POST', body });

test('a dictated edit stores the question with its voice note, exactly once', async () => {
  await seedChat(BOSS, { id: 'edit-voice', content: 'first question' });
  const seq = await firstSeq(admin, 'edit-voice');
  reply = 'after the edit';
  const res = await edit(admin, 'edit-voice', { seq, message: 'rewritten', voiceTranscript: true });
  assert.equal(res.status, 200);
  const chat = await settled(admin, 'edit-voice');
  assert.equal(chat.messages[0].content, wrapVoiceMessage('rewritten'));

  // The page may send the stored text back as it is: still one note.
  await edit(admin, 'edit-voice', { seq, message: wrapVoiceMessage('again'), voiceTranscript: true });
  const again = await settled(admin, 'edit-voice');
  assert.equal(again.messages[0].content, wrapVoiceMessage('again'));
});

test('a typed edit has no voice note', async () => {
  await seedChat(BOSS, { id: 'edit-typed', content: 'typed first' });
  const seq = await firstSeq(admin, 'edit-typed');
  await edit(admin, 'edit-typed', { seq, message: 'typed, rewritten' });
  const chat = await settled(admin, 'edit-typed');
  assert.equal(chat.messages[0].content, escapeVoiceMessage('typed, rewritten'));
  assert.equal(isVoiceMessage(chat.messages[0].content), false);
});

test('asking a dictated question again unchanged keeps its note; a hand edit drops it', async () => {
  await seedChat(BOSS, { id: 'retry-voice', content: wrapVoiceMessage('spoken question') });
  const seq = await firstSeq(admin, 'retry-voice');
  await edit(admin, 'retry-voice', { seq, message: 'spoken question' });
  let chat = await settled(admin, 'retry-voice');
  assert.equal(chat.messages[0].content, wrapVoiceMessage('spoken question'), 'retry keeps the note');

  await edit(admin, 'retry-voice', { seq, message: 'spoken question, typed' });
  chat = await settled(admin, 'retry-voice');
  assert.equal(chat.messages[0].content, 'spoken question, typed', 'a hand edit has no note');
});

test('a dictated edit is refused without the transcription feature, and nothing is rewound', async () => {
  await seedChat(PLAIN, { id: 'edit-refused', content: 'original' });
  const seq = await firstSeq(plain, 'edit-refused');
  const res = await edit(plain, 'edit-refused', { seq, message: 'changed', voiceTranscript: true });
  assert.equal(res.status, 403);
  assert.deepEqual(res.data, { error: 'feature_disabled', feature: 'transcription' });
  const chat = (await plain('/api/chats/edit-refused')).data;
  assert.equal(chat.messages[0].content, 'original');
});

test('fork, export and search read a dictated edit as its visible text', async () => {
  await seedChat(BOSS, { id: 'share-voice', content: 'first' });
  const seq = await firstSeq(admin, 'share-voice');
  await edit(admin, 'share-voice', { seq, message: 'rewritten question', voiceTranscript: true });
  await settled(admin, 'share-voice');

  const fork = await admin(`/api/chats/share-voice/questions/${seq}/fork`, { method: 'POST', body: { at: 'question' } });
  assert.equal(fork.status, 201);
  const forked = (await admin(`/api/chats/${fork.data.chat.id}`)).data;
  assert.equal(forked.messages[0].content, wrapVoiceMessage('rewritten question'));

  const md = await fetch(`${base}/api/chats/share-voice/export?format=md`, { headers: HEADERS });
  const text = await md.text();
  assert.match(text, /rewritten question/);
  assert.ok(!text.includes('⁣'), 'no sentinel in the export');
  assert.ok(!text.includes('speech-to-text'), 'no voice note text in the export');

  const search = (await admin('/api/search?q=rewritten')).data.results;
  assert.ok(search.length > 0, 'the edited question is found');
  for (const hit of search) {
    assert.ok(!hit.snippet.includes('⁣') && !hit.snippet.includes('speech-to-text'));
  }
});
