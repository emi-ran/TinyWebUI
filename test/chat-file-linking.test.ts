import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '../server/server.ts';
import { Store } from '../server/store/index.ts';
import { createServer } from 'node:http';
import { visibleFiles } from '../server/tools/file_tools.ts';
import { callReadDocument } from '../server/tools/document_tool.ts';

test('chat documents link to deduplicated library files; quota failure keeps the attachment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-chat-library-')), db = join(dir, 'db');
  const initial = new Store(db);
  for (const id of ['chat-a', 'chat-b', 'chat-c']) {
    initial.chats.create({ id }, null); initial.messages.add(id, { role: 'user', content: 'existing conversation' });
  }
  initial.close();
  const srv = await start({ port: 0, dbPath: db, configFile: false, mcpServers: {}, config: { authMode: 'local', storageQuotaMb: 1 } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`;
  const upload = async (chat: string, data: string) => {
    const response = await fetch(`${base}/api/chats/${chat}/documents`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ filename: 'notes.txt', mime: 'text/plain', dataBase64: Buffer.from(data).toString('base64') }) });
    assert.equal(response.status, 200);
    return await response.json() as { document: { id: string } };
  };
  try {
    const a = await upload('chat-a', 'same bytes'), b = await upload('chat-b', 'same bytes');
    const files = await (await fetch(`${base}/api/files`)).json() as { files: { id: string }[] };
    assert.equal(files.files.length, 1);
    const large = await upload('chat-c', 'x'.repeat(1024 * 1024 + 1));
    const store = new Store(db);
    try {
      assert.equal(store.documents.get(a.document.id, null)?.file_id, files.files[0].id);
      assert.equal(store.documents.get(b.document.id, null)?.file_id, files.files[0].id);
      assert.equal(store.documents.get(large.document.id, null)?.file_id, null);
      assert.equal(store.documents.get(large.document.id, null)?.content.length, 1024 * 1024 + 1);
    } finally { store.close(); }
  } finally { await srv.shutdown(); rmSync(dir, { recursive: true, force: true }); }
});

test('first message places pending document and chat image only in its isolated project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-chat-private-')), db = join(dir, 'db');
  const seed = new Store(db), project = seed.projects.create('Private', null)!;
  seed.projects.update(project.id, { memoryMode: 'isolated' }, null);
  const peer = seed.chats.create({ id: 'peer' }, null)!;
  seed.messages.add(peer.id, { role: 'user', content: 'hello' }); seed.close();
  const model = createServer((req, res) => {
    req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  const srv = await start({ port: 0, dbPath: db, configFile: false, mcpServers: {}, config: { authMode: 'local',
    baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'm', models: [{ id: 'm', tags: ['vision'] }], autoTitle: false } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`;
  try {
    const response = await fetch(`${base}/api/chats/new-private/documents`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ filename: 'secret.txt', mime: 'text/plain', dataBase64: Buffer.from('secret content').toString('base64') }) });
    const uploaded = await response.json() as { document: { id: string } };
    const before = new Store(db);
    try {
      assert.equal(before.files.list(null, null).length, 0);
      assert.equal(before.documents.get(uploaded.document.id, null)?.file_id, null);
      assert.equal(before.documents.isPending(uploaded.document.id, null), true);
      assert.ok(!visibleFiles(before, peer.id, null)?.documents.some(d => d.id === uploaded.document.id));
      assert.doesNotMatch(await callReadDocument({ document_id: uploaded.document.id }, { store: before, chatId: peer.id }), /secret content/);
    } finally { before.close(); }
    const invalid = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      chatId: 'never-created-docs', folder: 'Missing', message: 'read this', documentIds: [uploaded.document.id]
    }) });
    assert.equal(invalid.status, 400);
    const newInvalid = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      chatId: 'never-created', folder: 'Missing', message: 'read', images: [{ mime: 'image/png', dataBase64: 'eA==' }]
    }) });
    assert.equal(newInvalid.status, 400);
    const afterInvalid = new Store(db);
    try {
      assert.equal(afterInvalid.files.list(null, null).length, 0);
      assert.equal(afterInvalid.chats.get('never-created', null), null);
      assert.equal(afterInvalid.chats.byId('never-created-docs'), null, 'a refused documentIds turn leaves no chat behind');
    } finally { afterInvalid.close(); }
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const sent = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      chatId: 'new-private', folder: 'Private', message: 'read this', documentIds: [uploaded.document.id],
      images: [{ filename: 'figure.png', mime: 'image/png', dataBase64: png.toString('base64') }]
    }) });
    assert.equal(sent.status, 200); await sent.text();
    const after = new Store(db);
    try {
      assert.equal(after.files.list(null, null).length, 0);
      const files = after.files.list(null, project.id);
      assert.equal(files.length, 2); assert.ok(files.some(f => f.name === 'figure.png' && f.kind === 'image'));
      assert.ok(files.some(f => f.id === after.documents.get(uploaded.document.id, null)?.file_id));
      assert.equal(after.documents.isPending(uploaded.document.id, null), false);
      assert.ok(!visibleFiles(after, peer.id, null)?.files.some(f => files.some(p => p.id === f.id)));
    } finally { after.close(); }
  } finally { await srv.shutdown(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('without the folders feature a folder name is ignored, not refused, and the attachment stays unfiled', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-chat-nofolders-')), db = join(dir, 'chats.db');
  const model = createServer((req, res) => {
    req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  let srv: Awaited<ReturnType<typeof start>> | null = null;
  try {
    srv = await start({ port: 0, host: '127.0.0.1', dbPath: db, configFile: false, mcpServers: {}, config: { authMode: 'trusted-header',
      trustedProxyCidrs: ['127.0.0.1/32', '::1/128'], baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: 'k', model: 'm', models: [{ id: 'm' }], autoTitle: false,
      access: { newUsers: 'approved', bootstrapAdmins: [], roles: { user: { features: ['chat', 'attachments'], models: ['m'] } } } } });
    const base = `http://127.0.0.1:${srv.address()!.port}`;
    const call = (path: string, body?: unknown) => fetch(`${base}${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'x-tinysuite-user-id': 'sub-nofolders' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const up = await call('/api/chats/plain-chat/documents', { filename: 'notes.txt', mime: 'text/plain', dataBase64: Buffer.from('plain notes').toString('base64') });
    assert.equal(up.status, 200);
    const { document } = await up.json() as { document: { id: string } };
    const sent = await call('/api/chat', { chatId: 'plain-chat', folder: 'Missing', message: 'read this', documentIds: [document.id] });
    assert.equal(sent.status, 200); await sent.text();
    const store = new Store(db);
    try {
      const chat = store.chats.byId('plain-chat');
      assert.ok(chat, 'the turn ran');
      assert.equal(chat.folder, null, 'the folder was ignored');
      assert.equal(store.documents.isPending(document.id, chat.user_id), false);
      const linked = store.documents.get(document.id, chat.user_id)?.file_id;
      assert.ok(linked, 'the attachment was kept in the library');
      assert.ok(store.files.list(chat.user_id, null).some(f => f.id === linked), 'with no project');
      // An isolated project of this person is not bypassed by the folder being ignored: refused, nothing created.
      const isolated = store.projects.create('Private', chat.user_id)!;
      store.projects.update(isolated.id, { memoryMode: 'isolated' }, chat.user_id);
      const filesBefore = store.files.list(chat.user_id, null).length;
      const refused = await call('/api/chat', { chatId: 'isolated-refused', folder: 'Private', message: 'read', documentIds: [document.id] });
      assert.equal(refused.status, 400);
      assert.equal(store.chats.byId('isolated-refused'), null, 'no chat left behind');
      assert.equal(store.files.list(chat.user_id, null).length, filesBefore);
    } finally { store.close(); }
  } finally {
    await srv?.shutdown(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true });
  }
});

test('editing a question normalizes images before saving them in the library', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-edit-images-')), db = join(dir, 'db');
  const seed = new Store(db); seed.chats.create({ id: 'edit-image' }, null);
  seed.messages.add('edit-image', { role: 'user', content: 'before' });
  const seq = seed.messages.list('edit-image')[0].seq; seed.close();
  const model = createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'); });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  const srv = await start({ port: 0, dbPath: db, configFile: false, mcpServers: {}, config: { authMode: 'local', baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'm', models: [{ id: 'm', tags: ['vision'] }], autoTitle: false } });
  try {
    const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
    const response = await fetch(`http://127.0.0.1:${addr.port}/api/chats/edit-image/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seq, message: 'edited', images: [
      { mime: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') },
      { mime: 'image/png', data: Buffer.from('png bytes').toString('base64'), filename: 'safe.png' }
    ] }) });
    assert.equal(response.status, 200);
    for (let i = 0; i < 100; i++) {
      const current = await (await fetch(`http://127.0.0.1:${addr.port}/api/chats/edit-image`)).json() as { running: boolean };
      if (!current.running) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const store = new Store(db);
    try { const files = store.files.list(null, null); assert.equal(files.length, 1); assert.equal(files[0].mime, 'image/png'); assert.equal(files[0].name, 'safe.png'); }
    finally { store.close(); }
  } finally { await srv.shutdown(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});
