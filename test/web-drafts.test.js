// What is typed or staged in the composer survives a refused send, a chat
// switch and a running turn. The real stores, against a scripted fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useChat } from '../web/src/stores/chat.ts';
import { useAttachments } from '../web/src/stores/attachments.ts';
import { useUi } from '../web/src/stores/ui.ts';

const saved = new Map();
Object.assign(globalThis, {
  window: globalThis, document: { hidden: true, title: '' },
  location: { pathname: '/', search: '' }, history: { pushState() {}, replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }),
  requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout
});
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, String(v)), removeItem: (k) => saved.delete(k)
} });

let refuse = false;
let queued = [];
const settle = () => new Promise((r) => setTimeout(r, 30));
function fresh() {
  saved.clear(); queued = []; refuse = false;
  setActivePinia(createPinia());
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path === '/api/chat') {
      if (refuse) { useChat().draft = 'typed since'; return Response.json({ error: 'refused' }, { status: 500 }); }
      return new Response(`data: ${JSON.stringify({ type: 'text', delta: 'hi' })}\n\ndata: ${JSON.stringify({ type: 'done' })}\n\n`);
    }
    if (path.endsWith('/queue')) { queued.push(JSON.parse(options.body)); return Response.json({ items: [] }); }
    if (path.endsWith('/documents/attach')) return Response.json({ document: { id: 'copy', filename: 'a.txt', char_len: 1 } });
    if (path.endsWith('/questions')) return Response.json({ seqs: refuse ? [] : [1] });
    const chat = /^\/api\/chats\/(\w+)$/.exec(path);
    if (chat) return Response.json({ id: chat[1], title: chat[1], messages: [], queued: [], documents: [] });
    return Response.json({ chats: [], folders: [], projects: [] });
  };
  return useChat();
}

test('a refused message returns to the box with its files, ahead of what was typed since', async () => {
  const chat = fresh();
  useAttachments().stageExisting({ id: 'doc', filename: 'a.txt', char_len: 1 });
  chat.draft = 'question';
  refuse = true;
  await chat.send();
  await settle();
  assert.equal(chat.draft, 'question\n\ntyped since');
  assert.equal(useAttachments().pending.length, 1);
  assert.deepEqual(chat.model.items.map((i) => i.kind), ['error']);
  // The server never took the chat, so a reload finds the words under a new chat.
  chat.newChat();
  assert.equal(chat.draft, 'question\n\ntyped since');
});

test('each chat keeps its own draft', async () => {
  const chat = fresh();
  chat.draft = 'for a new chat';
  await chat.openChat('one');
  assert.equal(chat.draft, '');
  chat.draft = 'for one';
  await chat.openChat('two');
  assert.equal(chat.draft, '');
  await chat.openChat('one');
  assert.equal(chat.draft, 'for one');
  await chat.openChat('one', { url: false, resume: true });
  assert.equal(chat.draft, 'for one');
  chat.newChat();
  assert.equal(chat.draft, 'for a new chat');
  await chat.send();
  await settle();
  chat.newChat();
  assert.equal(chat.draft, '', 'a sent message is no draft');
});

test('words typed while a chat is still loading go to that chat', async () => {
  const chat = fresh();
  const opening = chat.openChat('one');
  chat.draft = 'early';
  await opening;
  assert.equal(chat.draft, 'early');
  chat.newChat();
  assert.equal(chat.draft, '');
});

test('a temporary chat leaves no draft behind', () => {
  const chat = fresh();
  chat.draft = 'secret';
  chat.setTemporary(true);
  chat.draft = 'secret too';
  assert.equal([...saved.values()].some((v) => v.includes('secret')), false);
});

test('mid-answer, a message steers with its files, or waits when set to', async () => {
  const chat = fresh();
  await chat.openChat('one');
  chat.busy = true;
  useAttachments().stageExisting({ id: 'doc', filename: 'a.txt', char_len: 1 });
  await chat.send();
  assert.equal(queued[0].kind, 'steer');
  assert.deepEqual(queued[0].documentIds, ['copy']);
  assert.equal(useAttachments().pending.length, 0);
  useUi().setBusySend('followup');
  chat.draft = 'later';
  await chat.send();
  assert.equal(queued[1].kind, 'followup');
  assert.equal(queued[1].message, 'later');
});
