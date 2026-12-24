// Words, files and edits the person gave the page are not lost when a request
// fails or the chat is left or redrawn meanwhile. Real stores, scripted fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useChat } from '../web/src/stores/chat.ts';
import { useChats } from '../web/src/stores/chats.ts';
import { useAttachments } from '../web/src/stores/attachments.ts';
import { useResearch } from '../web/src/stores/research.ts';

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

const wait = (ms = 20) => new Promise((r) => setTimeout(r, ms));
let calls, fail, upload;
const bad = () => Response.json({ error: 'refused' }, { status: 500 });
function fresh() {
  saved.clear(); calls = []; fail = new Set(); upload = null;
  setActivePinia(createPinia());
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url), method = options.method || 'GET';
    if (options.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (method !== 'GET') calls.push({ method, path, body: options.body && JSON.parse(options.body) });
    if (path.endsWith('/documents/attach')) {
      await new Promise((r) => { upload = r; });
      return fail.has('upload') ? bad() : Response.json({ document: { id: 'copy', filename: 'a.txt', char_len: 1 } });
    }
    if (path === '/api/chat') return fail.has('chat') ? bad() : new Response('data: {"type":"done"}\n\n');
    if (path.startsWith('/api/research')) return bad();
    if (path.startsWith('/api/search')) return fail.has('search') ? bad() : Response.json({ results: [] });
    if (path.endsWith('/edit') || path.endsWith('/answer')) return fail.has('edit') ? bad() : Response.json({});
    if (path.endsWith('/questions')) return Response.json({ seqs: [1] });
    const chat = /^\/api\/chats\/([\w-]+)$/.exec(path);
    if (chat) return Response.json({ id: chat[1], title: chat[1], queued: [], documents: [], messages: [{ role: 'user', content: 'q', seq: 1 }, { role: 'assistant', content: 'a', seq: 2 }] });
    return Response.json({ chats: [], folders: [], projects: [] });
  };
  return useChat();
}
const doc = { id: 'doc', filename: 'a.txt', char_len: 1 };
const posts = () => calls.filter((c) => c.path === '/api/chat');
const errors = (chat) => chat.model.items.filter((i) => i.kind === 'error').map((i) => i.text);
async function sendAndLeave(chat, to = () => chat.openChat('two')) {
  useAttachments().stageExisting(doc);
  chat.draft = 'question';
  const sending = chat.send();
  await wait();
  await to();
  upload();
  await sending;
  await wait();
}

test('a message whose chat is left during the upload still goes, to its own chat', async () => {
  const chat = fresh();
  await chat.openChat('one');
  await sendAndLeave(chat);
  assert.equal(posts().length, 1);
  assert.equal(posts()[0].body.chatId, 'one');
  assert.deepEqual(posts()[0].body.documentIds, ['copy']);
  assert.equal(chat.chatId, 'two');
  assert.equal(chat.busy, false);
  assert.equal(useAttachments().chatDocuments.length, 0, 'the file is not listed in the other chat');
});

for (const step of ['upload', 'chat']) test(`left, then refused (${step}): text and file wait in their own chat`, async () => {
  const chat = fresh();
  await chat.openChat('one');
  fail.add(step);
  await sendAndLeave(chat);
  assert.equal(chat.draft, '');
  assert.equal(useAttachments().pending.length, 0);
  assert.match(errors(chat).at(-1), /one/);
  await chat.openChat('one');
  assert.equal(chat.draft, 'question');
  assert.equal(useAttachments().pending.length, 1);
});

test('a new chat left for another is refused: the words are back under New chat', async () => {
  const chat = fresh();
  fail.add('chat');
  await sendAndLeave(chat);
  chat.newChat();
  assert.equal(chat.draft, 'question');
  assert.equal(useAttachments().pending.length, 1);
});

test('a temporary chat left during the upload sends and keeps nothing', async () => {
  const chat = fresh();
  chat.setTemporary(true);
  await sendAndLeave(chat, async () => chat.newChat());
  assert.equal(posts().length, 0);
  assert.equal(chat.draft, '');
  assert.equal([...saved.values()].some((v) => v.includes('question')), false);
});

const edit = (text) => ({ seq: 1, text, docs: new Set(), images: new Set() });
const user = (chat) => chat.model.items.find((i) => i.kind === 'user');

test('a question edit survives a redraw and a failed save, and closes once saved', async () => {
  const chat = fresh();
  await chat.openChat('one');
  chat.beginEdit(edit('better'));
  useAttachments().stageExisting(doc, 'edit');
  await chat.openChat('one', { url: false, resume: true });
  assert.equal(chat.editing, user(chat).id);
  const save = async () => {
    const asked = chat.askAction({ kind: 'edit-question', itemId: user(chat).id, seq: 1, payload: { seq: 1, message: 'better' } });
    const run = chat.confirmAction();
    await wait(); upload(); await run;
    return asked;
  };
  fail.add('edit');
  assert.equal(await save(), false);
  assert.equal(chat.questionEdit.text, 'better');
  assert.equal(useAttachments().editing.length, 1);
  assert.deepEqual(errors(chat), ['refused']);
  fail.clear();
  assert.equal(await save(), true);
  assert.equal(chat.editing, null);
  assert.equal(useAttachments().editing.length, 0);
});

test('an edit confirmed before leaving is saved in its own chat, and does not pull the person back', async () => {
  const chat = fresh();
  await chat.openChat('one');
  chat.beginEdit(edit('better'));
  useAttachments().stageExisting(doc, 'edit');
  chat.askAction({ kind: 'edit-question', itemId: user(chat).id, seq: 1, payload: { seq: 1, message: 'better' } });
  const run = chat.confirmAction();
  await wait(); await chat.openChat('two'); upload(); await run;
  assert.equal(calls.find((c) => c.path.endsWith('/edit')).path, '/api/chats/one/edit');
  assert.equal(chat.chatId, 'two');
});

test('an answer edit stays open when saving fails', async () => {
  const chat = fresh();
  await chat.openChat('one');
  chat.beginAnswerEdit({ seq: 1, text: 'mine' });
  fail.add('edit');
  const save = () => { const asked = chat.askAction({ kind: 'edit-answer', itemId: 't', seq: 1, content: 'mine' }); chat.confirmAction(); return asked; };
  assert.equal(await save(), false);
  assert.equal(chat.answerEdit.text, 'mine');
  fail.clear();
  assert.equal(await save(), true);
  assert.equal(chat.answerEdit, null);
});

test('a refused research question goes back into the box', async () => {
  const chat = fresh();
  await useResearch().submitQuestion('look into this');
  assert.equal(chat.draft, 'look into this');
});

test('a search that did not get through is not "no matches"', async () => {
  fresh();
  const chats = useChats();
  fail.add('search');
  chats.search('x'); await wait(200);
  assert.equal(chats.failed, true);
  fail.clear();
  chats.search('xy'); await wait(200);
  assert.equal(chats.failed, false);
});
