// Tenant isolation, as a matrix: Alice aims every user-scoped route at Bob's
// ids and must get "no such thing" -- never Bob's data, never a change to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { trustedServer } from './trusted-helpers.js';

const { srv, base, as, seedChat } = await trustedServer();
test.after(() => srv.shutdown());

const alice = as({ id: 'sub-alice', email: 'alice@example.com', role: 'admin' });
const bob = as({ id: 'sub-bob', email: 'bob@example.com' });

// Bob's world: a chat with a searchable message, a document, a folder, an automation.
await seedChat({ id: 'sub-bob', email: 'bob@example.com' }, { id: 'bob-chat', title: 'Bob private', content: 'zanzibarsecret plans' });
const bobDoc = (await bob('/api/chats/bob-chat/documents', { method: 'POST', body: {
  filename: 'bob.txt', mime: 'text/plain', dataBase64: Buffer.from('bob document body').toString('base64')
} })).data.document;
await bob('/api/folders', { method: 'POST', body: { name: 'bob-folder' } });
const bobAuto = (await bob('/api/automations', { method: 'POST', body: {
  chatId: 'bob-chat', name: 'bob job', prompt: 'p', cron: '0 9 * * *', timezone: 'UTC'
} })).data.automation;

test('setup: Bob owns what he made', async () => {
  assert.ok(bobDoc?.id);
  assert.ok(bobAuto?.id);
  assert.equal((await bob('/api/chats/bob-chat')).status, 200);
});

test('Alice cannot read, change or delete anything of Bob\'s by id', async () => {
  const denied = [
    ['GET', '/api/chats/bob-chat'],
    ['POST', '/api/chats/bob-chat/organize', { folder: 'x', tags: ['t'] }],
    ['DELETE', '/api/chats/bob-chat'],
    ['GET', '/api/chats/bob-chat/stream'],
    ['POST', '/api/chats/bob-chat/stop', {}],
    ['POST', '/api/chats/bob-chat/approve', { id: 'x', decision: 'allow' }],
    ['POST', '/api/chats/bob-chat/edit', { seq: 0, message: 'hijack' }],
    ['POST', '/api/chats/bob-chat/documents', { filename: 'a.txt', mime: 'text/plain', dataBase64: Buffer.from('x').toString('base64') }],
    ['POST', '/api/chat', { chatId: 'bob-chat', message: 'hijack' }],
    ['GET', `/api/documents/${bobDoc.id}`],
    ['GET', `/api/documents/${bobDoc.id}/original`],
    ['POST', '/api/chats/alice-own/documents/attach', { documentId: bobDoc.id }],
    ['GET', `/api/automations/${bobAuto.id}/runs`],
    ['PATCH', `/api/automations/${bobAuto.id}`, { enabled: false }],
    ['POST', `/api/automations/${bobAuto.id}/trigger`, {}],
    ['DELETE', `/api/automations/${bobAuto.id}`],
  ];
  for (const [method, path, body] of denied) {
    const { status } = await alice(path, { method, body });
    assert.ok(status === 404 || status === 403 || status === 400, `${method} ${path} -> ${status}`);
  }
  // And nothing of Bob's moved.
  const still = await bob('/api/chats/bob-chat');
  assert.equal(still.status, 200);
  assert.equal(still.data.messages.length, 1);
  assert.equal((await bob(`/api/documents/${bobDoc.id}`)).status, 200);
  const autos = (await bob('/api/automations')).data.automations;
  assert.equal(autos.find((a) => a.id === bobAuto.id)?.enabled, true);
});

test('Alice\'s lists, search, folders and usage show none of Bob\'s rows', async () => {
  assert.deepEqual((await alice('/api/chats')).data.chats ?? (await alice('/api/chats')).data, []);
  assert.deepEqual((await alice('/api/search?q=zanzibarsecret')).data.results, []);
  assert.equal((await bob('/api/search?q=zanzibarsecret')).data.results.length, 1);
  assert.ok(!(await alice('/api/folders')).data.folders.includes('bob-folder'));
  assert.deepEqual((await alice('/api/automations')).data.automations, []);
  const usage = (await alice('/api/usage')).data;
  assert.deepEqual(usage.days, []);
});


test('the earlier-files picker lists only the caller\'s own, and attaching copies it into their chat', async () => {
  assert.equal((await alice('/api/documents')).data.documents.some((d) => d.id === bobDoc.id), false);
  const mine = (await bob('/api/documents')).data.documents;
  assert.ok(mine.some((d) => d.id === bobDoc.id));

  const { status, data } = await bob('/api/chats/bob-second/documents/attach', { method: 'POST', body: { documentId: bobDoc.id } });
  assert.equal(status, 200);
  assert.notEqual(data.document.id, bobDoc.id);
  assert.equal(data.chatId, 'bob-second');
});

test('GET /api/documents rows carry a fileId (null or string)', async () => {
  const rows = (await bob('/api/documents')).data.documents;
  assert.ok(rows.length > 0);
  for (const d of rows) assert.ok(d.fileId === null || typeof d.fileId === 'string', `fileId on ${d.id}`);
});

test('renaming files and documents preserves extensions and ownership', async () => {
  const linked = (await bob(`/api/documents/${bobDoc.id}`)).data;
  assert.ok(linked.fileId);
  const filePath = `/api/files/${linked.fileId}`;
  const docPath = `/api/documents/${bobDoc.id}`;
  for (const path of [filePath, docPath]) {
    assert.equal((await alice(path, { method: 'PATCH', body: { name: 'stolen.txt' } })).status, 404);
    for (const name of ['', 'changed.pdf', 'bad/name.txt', 'bad\\name.txt', 'bad\nname.txt']) {
      assert.equal((await bob(path, { method: 'PATCH', body: { name } })).status, 400, `${path}: ${JSON.stringify(name)}`);
    }
  }
  const hidden = await fetch(`${base}/api/files?name=.pdf`, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-tinysuite-user-id': 'sub-bob', 'x-tinysuite-email': 'bob@example.com' }, body: 'hidden' });
  const hiddenPath = `/api/files/${(await hidden.json()).file.id}`;
  assert.equal((await bob(hiddenPath, { method: 'PATCH', body: { name: 'renamed.txt' } })).status, 400);
  assert.equal((await bob(hiddenPath, { method: 'PATCH', body: { name: 'renamed.pdf' } })).status, 200);
  assert.equal((await bob(filePath, { method: 'PATCH', body: { name: 'new.txt' } })).status, 200);
  assert.equal((await bob(docPath)).data.filename, 'new.txt');
  assert.equal((await bob(docPath, { method: 'PATCH', body: { name: 'again.txt' } })).status, 200);
  assert.equal((await bob('/api/files')).data.files.find(f => f.id === linked.fileId).name, 'again.txt');
  const standalone = (await bob('/api/chats/rename-pending/documents', { method: 'POST', body: {
    filename: 'pending.txt', mime: 'text/plain', dataBase64: Buffer.from('unique pending rename').toString('base64')
  } })).data.document;
  const standalonePath = `/api/documents/${standalone.id}`;
  assert.equal((await alice(standalonePath, { method: 'PATCH', body: { name: 'x.txt' } })).status, 404);
  assert.equal((await bob(standalonePath, { method: 'PATCH', body: { name: 'renamed.txt' } })).status, 200);
  assert.equal((await bob(standalonePath)).data.filename, 'renamed.txt');
});


test('page text is ordered and private to the file owner', async () => {
  const upload = await fetch(`${base}/api/files?name=private.pdf`, { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-tinysuite-user-id': 'sub-bob', 'x-tinysuite-email': 'bob@example.com' }, body: 'pdf' });
  assert.equal(upload.status, 200);
  const fileId = (await upload.json()).file.id;
  for (const page of [2, 1]) assert.equal((await bob(`/api/files/${fileId}/pages/${page}`, { method: 'PUT', body: { text: `text ${page}`, needsImage: false } })).status, 200);
  const own = await bob(`/api/files/${fileId}/pages/text/1`);
  assert.equal(own.status, 200);
  assert.deepEqual(own.data.pages.map(p => [p.page, p.text]), [[1, 'text 1'], [2, 'text 2']]);
  assert.equal((await alice(`/api/files/${fileId}/pages/text/1`)).status, 404);
});
