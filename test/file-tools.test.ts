import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { Store, CORPUS } from '../server/store/index.ts';
import { Retrieval } from '../server/retrieval/retrieval.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { createLibrary } from '../server/files/library.ts';
import { createFileProcessing } from '../server/files/processing.ts';
import { createRemoteEmbedder } from '../server/retrieval/embedding.ts';
import { toolExecutor } from '../server/chat/tool_executor.ts';
import { callReadDocument } from '../server/tools/document_tool.ts';
import { callFileTool, fileToolDefs } from '../server/tools/file_tools.ts';

test('file tools apply project and user visibility to lists, search and every id operation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-file-tools-')), store = new Store(':memory:');
  for (const id of ['alice', 'bob']) store.db.prepare("INSERT INTO users(id,role,status,created_at) VALUES(?,'user','approved',0)").run(id);
  const project = store.projects.create('Private', 'alice')!;
  store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
  const shared = store.chats.create({}, 'alice')!, inside = store.chats.create({}, 'alice')!, other = store.chats.create({}, 'bob')!;
  store.chats.organize(inside.id, { folder: 'Private' }, 'alice');
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => DEFAULTS });
  const processing = createFileProcessing({ store, library, config: () => DEFAULTS });
  const retrieval = new Retrieval(store, { mode: 'lexical' });
  const add = (projectId: string | null, userId: string, name: string, text: string) => library.save(Readable.from([text]), { projectId, name, mime: 'text/plain', kind: 'text', source: 'upload' }, userId);
  const ctx = (chatId: string, userId: string) => ({ store, chatId, userId, library, processing, retrieval, budget: 8000, fileReadBudget: { remaining: 30 }, unattended: false, askUser: null, attachImage: () => {} });
  try {
    const privateFile = await add(project.id, 'alice', 'private.txt', 'needle private content');
    const sharedFile = await add(null, 'alice', 'shared.txt', 'needle shared content');
    const otherFile = await add(null, 'bob', 'other.txt', 'needle other content');
    const legacy = store.documents.add(inside.id, { filename: 'old.txt', content: 'needle legacy content' });
    const sharedLegacy = store.documents.add(shared.id, { filename: 'old-shared.txt', content: 'needle shared legacy' });
    const outside = ctx(shared.id, 'alice'), privateCtx = ctx(inside.id, 'alice'), bob = ctx(other.id, 'bob');
    const list = await callFileTool('list_files', {}, outside);
    assert.match(list, /shared.txt/); assert.doesNotMatch(list, /private.txt|other.txt|old.txt/);
    assert.equal(await callFileTool('list_files', { after: '', before: null }, outside), list);
    const search = await callFileTool('search_files', { query: 'needle' }, privateCtx);
    assert.match(search, /private content/); assert.match(search, /legacy content/); assert.doesNotMatch(search, /shared content|other content/);
    for (const name of ['file_outline', 'read_file_pages', 'view_file_page', 'summarize_file_section']) {
      for (const id of [privateFile.id, legacy.id, otherFile.id]) {
        assert.match(await callFileTool(name, { file_id: id, from: 1, to: 1, page: 1, question: 'what', section: 'one' }, outside), /not found|not accessible/);
      }
      for (const id of [sharedFile.id, sharedLegacy.id, otherFile.id]) {
        assert.match(await callFileTool(name, { file_id: id, from: 1, to: 1, page: 1, question: 'what', section: 'one' }, privateCtx), /not found|not accessible/);
      }
      for (const id of [privateFile.id, legacy.id, sharedFile.id, sharedLegacy.id]) {
        assert.match(await callFileTool(name, { file_id: id, from: 1, to: 1, page: 1, question: 'what', section: 'one' }, bob), /not found|not accessible/);
      }
    }
    assert.doesNotMatch(await callFileTool('list_files', {}, bob), /private.txt|shared.txt|old.txt|old-shared.txt/);
    assert.doesNotMatch(await callFileTool('search_files', { query: 'needle' }, bob), /private content|shared content|legacy content/);
    assert.match(await callFileTool('create_text_file', { name: 'result.txt', content: 'new isolated result' }, privateCtx), /Created/);
    assert.ok(store.files.list('alice', project.id).some(f => f.name === 'result.txt' && f.source === 'model'));
    assert.ok(!store.files.list('alice', null).some(f => f.name === 'result.txt'));
    assert.match(await callFileTool('read_file_pages', { file_id: legacy.id, from: 1, to: 1 }, privateCtx), /legacy content/);
    assert.match(await callFileTool('read_file_pages', { file_id: sharedFile.id, from: 1, to: 11 }, outside), /at most 10/);
    outside.fileReadBudget.remaining = 0;
    assert.match(await callFileTool('read_file_pages', { file_id: sharedFile.id, from: 1, to: 1 }, outside), /budget/);
    assert.ok(fileToolDefs().every(d => !/delete|overwrite|rename|move/.test(d.function.name)));
  } finally { await processing.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('shared projects and Space are visible with the current project ranked first', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-file-ranking-')), store = new Store(':memory:');
  const own = store.projects.create('Own', null)!, other = store.projects.create('Other', null)!;
  const chat = store.chats.create({}, null)!; store.chats.organize(chat.id, { folder: 'Own' }, null);
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => DEFAULTS });
  const processing = createFileProcessing({ store, library, config: () => DEFAULTS }), retrieval = new Retrieval(store, { mode: 'lexical' });
  const ctx = { store, chatId: chat.id, userId: null, library, processing, retrieval, budget: 8000, fileReadBudget: { remaining: 30 }, unattended: false, askUser: null, attachImage: () => {} };
  try {
    for (const [projectId, name] of [[null, 'space'], [other.id, 'other'], [own.id, 'own']] as const) {
      await library.save(Readable.from([`needle ${name}`]), { projectId, name: `${name}.txt`, mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    }
    const outsideChat = store.chats.create({}, null)!;
    const outsideDoc = store.documents.add(outsideChat.id, { filename: 'outside.txt', content: 'private outside text' });
    assert.equal(await callFileTool('search_files', { query: '' }, ctx), await callFileTool('list_files', {}, ctx));
    for (const [name, args] of [['list_files', {}], ['search_files', { query: 'needle' }]] as const) {
      const result = await callFileTool(name, args, ctx);
      assert.ok(result.indexOf('own.txt') < result.indexOf('space.txt'));
      assert.ok(result.indexOf('own.txt') < result.indexOf('other.txt'));
      assert.match(result, /space.txt/); assert.match(result, /other.txt/);
      assert.match(result, /own.txt[^\n]*project file/); assert.match(result, /space.txt[^\n]*outside project/);
    }
    const outsideFile = store.files.list(null, null)[0];
    store.projects.update(own.id, { fileAccess: 'isolated' }, null);
    assert.doesNotMatch(await callFileTool('list_files', {}, ctx), /space.txt|other.txt|outside.txt/);
    assert.match(await callFileTool('read_file_pages', { file_id: outsideFile.id, from: 1, to: 1 }, ctx), /not accessible/);
    assert.match(await callReadDocument({ document_id: outsideDoc.id }, ctx), /does not belong/);
  } finally { await processing.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('page budget spans calls in one turn and resets for the next turn', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-file-budget-')), store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => DEFAULTS });
  const processing = createFileProcessing({ store, library, config: () => DEFAULTS }), retrieval = new Retrieval(store, { mode: 'lexical' });
  const chat = store.chats.create({}, null)!;
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'a.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    for (let page = 1; page <= 31; page++) store.files.upsertPage(file.id, { page, status: 'text', text: `page ${page}` }, null);
    const hub = { isLocal: () => true, isGated: () => false, executionMode: () => 'sequential',
      call: (name: string, args: Record<string, unknown>, ctx: any) => callFileTool(name, args, { ...ctx, library, processing, retrieval }) };
    const make = () => toolExecutor({ cfg: DEFAULTS, chatId: chat.id, userId: null, store, hub: hub as any, emit: () => {}, unattended: true, approve: null, askUser: null, footer: () => '', hooks: {} });
    const call = (from: number, to: number) => ({ id: `p-${from}`, type: 'function' as const, function: { name: 'read_file_pages', arguments: JSON.stringify({ file_id: file.id, from, to }) } });
    const turn = make();
    for (const from of [1, 11, 21]) assert.doesNotMatch((await turn.execute([call(from, from + 9)], { round: from }))[0].message.content ?? '', /budget/);
    assert.match((await turn.execute([call(31, 31)], { round: 32 }))[0].message.content ?? '', /budget/);
    assert.match((await make().execute([call(31, 31)], { round: 1 }))[0].message.content ?? '', /page 31/);
  } finally { await processing.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('file corpus uses a mock embeddings endpoint for hybrid search and scopes candidates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-file-hybrid-')), store = new Store(':memory:');
  store.db.prepare("INSERT INTO users(id,role,status,created_at) VALUES('a','user','approved',0),('b','user','approved',0)").run();
  const inputs: string[] = [], requests: string[][] = [];
  const embedding = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { input: string[] };
    inputs.push(...body.input); requests.push(body.input);
    const data = body.input.map((s, index) => ({ index, embedding: /automobile|car/i.test(s) ? [1, 0] : [0, 1] }));
    res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data }));
  });
  await new Promise<void>(resolve => embedding.listen(0, '127.0.0.1', resolve));
  const addr = embedding.address(); if (!addr || typeof addr === 'string') throw new Error('No address');
  const embedder = createRemoteEmbedder({ embeddingBaseUrl: `http://127.0.0.1:${addr.port}/v1`, embeddingApiKey: '', embeddingModel: 'fake', embeddingDimensions: 2 })!;
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => DEFAULTS });
  const processing = createFileProcessing({ store, library, config: () => DEFAULTS });
  const retrieval = new Retrieval(store, { mode: 'hybrid', denseWeight: 0.8 }, embedder);
  const chat = store.chats.create({}, 'a')!;
  const ctx = { store, chatId: chat.id, userId: 'a', library, processing, retrieval, budget: 8000, fileReadBudget: { remaining: 30 }, unattended: false, askUser: null, attachImage: () => {} };
  try {
    const own = await library.save(Readable.from(['automobile maintenance']), { projectId: null, name: 'guide.txt', mime: 'text/plain', kind: 'text', source: 'upload' }, 'a');
    const legacy = store.documents.add(chat.id, { filename: 'legacy.txt', content: 'automobile historical manual' });
    const legacyMore = ['second', 'third'].map(word => store.documents.add(chat.id, { filename: `legacy-${word}.txt`, content: `automobile ${word} manual` }));
    const otherChat = store.chats.create({}, 'b')!;
    const hidden = store.documents.add(otherChat.id, { filename: 'hidden.txt', content: 'automobile private legacy' });
    await library.save(Readable.from(['automobile private user b']), { projectId: null, name: 'other.txt', mime: 'text/plain', kind: 'text', source: 'upload' }, 'b');
    await retrieval.ingest(CORPUS.FILES, own.id);
    for (const doc of [legacy, ...legacyMore, hidden]) await retrieval.ingest(CORPUS.DOCUMENTS, doc.id);
    const before = requests.length;
    const result = await callFileTool('search_files', { query: 'car' }, ctx);
    assert.match(result, /automobile maintenance/); assert.doesNotMatch(result, /private user b|other.txt/);
    assert.match(result, /automobile historical manual/); assert.doesNotMatch(result, /private legacy|hidden.txt/);
    for (const word of ['second', 'third']) assert.match(result, new RegExp(`automobile ${word} manual`));
    assert.ok(inputs.some(s => s.includes('automobile maintenance'))); assert.ok(inputs.some(s => s === 'car'));
    assert.ok(!inputs.some(s => s.includes('private user b')));
    // One query embedding per corpus (files, documents), not one per legacy document.
    assert.equal(requests.slice(before).filter(r => r.length === 1 && r[0] === 'car').length, 2);
  } finally { await processing.close(); await Promise.allSettled([...retrieval.pending.values()]); store.close(); embedding.closeAllConnections(); await new Promise<void>(resolve => embedding.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('on-demand outline reads initial pages; page view and section summaries use the document model and cache', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-file-demand-')), store = new Store(':memory:');
  const requests: { images: number; prompt: string }[] = [];
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: { type: string; text?: string }[] }[] };
    const content = body.messages.at(-1)?.content ?? [], numbers = content.flatMap(p => /^Page (\d+):$/.exec(p.text ?? '')?.[1] ?? []);
    const prompt = content.find(p => p.type === 'text')?.text ?? '';
    requests.push({ images: numbers.length, prompt });
    const answer = numbers.length > 1 ? JSON.stringify(Object.fromEntries(numbers.map(n => [n, `page ${n} content`]))) : prompt.includes('contents and section') ? 'Contents: section one' : prompt.includes('Summarize') ? 'Section summary' : prompt.includes('Answer the question') ? 'The table says 42' : 'page text';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const cfg = { ...DEFAULTS, documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${address.port}/v1` };
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => cfg });
  const processing = createFileProcessing({ store, library, config: () => cfg }), retrieval = new Retrieval(store, { mode: 'lexical' });
  const chat = store.chats.create({}, null)!;
  const ctx = { store, chatId: chat.id, userId: null, library, processing, retrieval, budget: 8000, fileReadBudget: { remaining: 30 }, unattended: false, askUser: null, attachImage: () => {} };
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'scan.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    for (let n = 1; n <= 6; n++) {
      store.files.upsertPage(file.id, { page: n, status: 'needs_read' }, null);
      await library.savePageImage(Readable.from([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])]), file.id, n, null);
    }
    store.files.set(file.id, { page_count: 6, read_mode: 'on_demand', status: 'partial' }, null);
    await processing.prepareOutline(file.id, null);
    assert.match(store.files.get(file.id, null)?.outline_json ?? '', /section one/);
    assert.equal(store.files.getPage(file.id, 6, null)?.status, 'needs_read');
    assert.match(await callFileTool('view_file_page', { file_id: file.id, page: 6, question: 'What is in the table?' }, ctx), /table says 42/);
    assert.equal(store.files.getPage(file.id, 6, null)?.status, 'needs_read');
    const beforeRead = requests.length;
    const both = await Promise.all([1, 2].map(() => callFileTool('read_file_pages', { file_id: file.id, from: 6, to: 6 }, ctx)));
    assert.ok(both.every(result => /page text/.test(result)));
    assert.equal(requests.length, beforeRead + 1);
    const args = { file_id: file.id, section: 'one', from: 1, to: 2 };
    assert.match(await callFileTool('summarize_file_section', args, ctx), /Section summary/);
    const count = requests.length;
    assert.match(await callFileTool('summarize_file_section', args, ctx), /Cached/);
    assert.equal(requests.length, count);
    assert.match(await callFileTool('summarize_file_section', { ...args, from: 2, to: 3 }, ctx), /Section summary/);
    assert.equal(requests.length, count + 1);
    store.files.upsertPage(file.id, { page: 6, status: 'needs_read', text: '' }, null);
    store.files.set(file.id, { read_mode: 'paused' }, null);
    const pausedCount = requests.length;
    for (const [name, options] of [
      ['read_file_pages', { from: 1, to: 6 }], ['view_file_page', { page: 6, question: 'what?' }],
      ['summarize_file_section', { section: 'one', from: 1, to: 2 }], ['summarize_file_section', { section: 'other', from: 1, to: 6 }]
    ] as const) {
      const result = await callFileTool(name, { file_id: file.id, ...options }, ctx);
      assert.match(result, /paused by the user/);
      if (name === 'summarize_file_section' && options.section === 'one') assert.match(result, /Section summary/);
    }
    assert.equal(requests.length, pausedCount);
    assert.ok(requests.every(r => r.images <= 5));
    assert.equal(store.files.reads(null).length, requests.length);
  } finally { await processing.close(); store.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});
