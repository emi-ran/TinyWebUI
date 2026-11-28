import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA, migrate } from '../server/store/schema.ts';
import { Store } from '../server/store/index.ts';
import { callMemory, MEMORY_SAVE, MEMORY_LIST, MEMORY_UPDATE, MEMORY_DELETE } from '../server/tools/memory_tool.ts';
import { callReadDocument } from '../server/tools/document_tool.ts';
import { callSearchChats } from '../server/tools/chat_search_tool.ts';
import { Retrieval } from '../server/retrieval/retrieval.ts';

test('folder migration preserves distinct prompts and is idempotent', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(SCHEMA);
    db.exec("ALTER TABLE folders ADD COLUMN prompt TEXT NOT NULL DEFAULT ''; INSERT INTO folders(name,user_id,created_at,prompt) VALUES('same',NULL,1,'first'),('same',NULL,2,'second'); PRAGMA user_version=20");
    migrate(db, { fresh: false });
    const first = db.prepare('SELECT id, name, prompt FROM folders').all();
    assert.equal(first.length, 1);
    assert.equal(first[0].prompt, 'first\n\nsecond');
    assert.equal(db.prepare('SELECT file_access FROM folders').get()!.file_access, 'shared');
    migrate(db, { fresh: false });
    assert.deepEqual(db.prepare('SELECT id, name, prompt FROM folders').all(), first);
  } finally { db.close(); }
});

test('organize, fork and restore create project rows with cleaned names', () => {
  const store = new Store(':memory:');
  try {
    const chat = store.chats.create({}, null)!;
    assert.equal(store.chats.organize(chat.id, { folder: '  organized  ' }, null)!.folder, 'organized');
    assert.ok(store.projects.getByName('organized', null)?.id);
    store.db.prepare('DELETE FROM folders WHERE name = ?').run('organized');
    const fork = store.chats.fork(chat.id, -1, { userId: null, withFiles: false })!;
    assert.equal(fork.chat.folder, 'organized');
    assert.ok(store.projects.getByName('organized', null)?.id);
    const restored = store.chats.restore({ id: 'restored', title: 'restored', createdAt: 1, updatedAt: 1,
      folder: '  imported  ', tagsJson: '[]', parentId: null, forkSeq: null, epoch: 0,
      windowSeq: -1, checkpointJson: null, pinnedAt: null, tasks: [], messages: [] }, null);
    assert.equal(restored.folder, 'imported');
    assert.ok(store.projects.getByName('imported', null)?.id);
  } finally { store.close(); }
});

test('deleting a file clears its document reference', () => {
  const store = new Store(':memory:');
  try {
    const chat = store.chats.create({}, null)!;
    const doc = store.documents.add(chat.id, { filename: 'test', content: 'text' });
    const file = store.files.add({ projectId: null, name: 'test', mime: 'text/plain', kind: 'text',
      hash: 'a'.repeat(64), size: 4, storage: 'local', source: 'upload' }, null).file;
    store.db.prepare('UPDATE documents SET file_id = ? WHERE id = ?').run(file.id, doc.id);
    store.files.remove(file.id, null);
    assert.equal(store.db.prepare('SELECT file_id FROM documents WHERE id = ?').get(doc.id)!.file_id, null);
  } finally { store.close(); }
});

test('memory management lists projects while keeping user scope', () => {
  const store = new Store(':memory:');
  try {
    const project = store.projects.create('private', null)!;
    store.db.prepare("INSERT INTO memories(id,user_id,project_id,content,kind,created_at,updated_at) VALUES('p',NULL,?,'secret','episodic',1,1),('g',NULL,NULL,'global','episodic',1,1)").run(project.id);
    const memories = store.memories.listWithProjects(null);
    assert.deepEqual(memories.map((m) => [m.id, m.projectId, m.projectName]).sort(), [['g', null, null], ['p', project.id, 'private']]);
    assert.deepEqual(store.memories.listWithProjects('other'), []);
  } finally { store.close(); }
});

test('memory tools enforce project visibility on reads and mutations', async () => {
  const store = new Store(':memory:');
  try {
    const p = store.projects.create('private', null)!;
    store.projects.update(p.id, { memoryMode: 'isolated' }, null);
    const privateChat = store.chats.create({}, null)!;
    store.chats.organize(privateChat.id, { folder: 'private' }, null);
    const publicChat = store.chats.create({}, null)!;
    const privateCtx = { store, userId: null, chatId: privateChat.id, budget: 8000 };
    const publicCtx = { store, userId: null, chatId: publicChat.id, budget: 8000 };
    const saved = JSON.parse(await callMemory(MEMORY_SAVE, { content: 'private fact', kind: 'episodic' }, privateCtx));
    await callMemory(MEMORY_SAVE, { content: 'public fact', kind: 'episodic' }, publicCtx);
    assert.match(await callMemory(MEMORY_LIST, {}, privateCtx), /private fact/);
    assert.doesNotMatch(await callMemory(MEMORY_LIST, {}, privateCtx), /public fact/);
    assert.doesNotMatch(await callMemory(MEMORY_LIST, {}, publicCtx), /private fact/);
    assert.match(await callMemory(MEMORY_UPDATE, { id: saved.memory.id, content: 'changed' }, publicCtx), /not found/);
    assert.equal(JSON.parse(await callMemory(MEMORY_DELETE, { id: saved.memory.id }, publicCtx)).deleted, false);
    store.projects.update(p.id, { memoryMode: 'shared' }, null);
    assert.match(await callMemory(MEMORY_LIST, {}, publicCtx), /private fact/);
    store.projects.update(p.id, { memoryMode: 'isolated' }, null);
    assert.doesNotMatch(await callMemory(MEMORY_LIST, {}, publicCtx), /private fact/);
  } finally { store.close(); }
});

test('document ids respect isolated projects and owner boundaries', async () => {
  const store = new Store(':memory:');
  try {
    store.db.exec("INSERT INTO users(id,created_at) VALUES('alice',1),('bob',1)");
    const project = store.projects.create('private', 'alice')!;
    store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
    const isolated = store.chats.create({}, 'alice')!;
    const sameProject = store.chats.create({}, 'alice')!;
    const shared = store.chats.create({}, 'alice')!;
    const otherUser = store.chats.create({}, 'bob')!;
    store.chats.organize(isolated.id, { folder: 'private' }, 'alice');
    store.chats.organize(sameProject.id, { folder: 'private' }, 'alice');
    const secret = store.documents.add(isolated.id, { filename: 'private.txt', content: 'isolated evidence' });
    const publicDoc = store.documents.add(shared.id, { filename: 'public.txt', content: 'shared evidence' });
    assert.match(await callReadDocument({ document_id: secret.id }, { store, chatId: sameProject.id }), /isolated evidence/);
    assert.match(await callReadDocument({ document_id: secret.id }, { store, chatId: shared.id }), /^Error:/);
    assert.match(await callReadDocument({ document_id: secret.id }, { store, chatId: otherUser.id }), /^Error:/);
    assert.match(await callReadDocument({ document_id: publicDoc.id }, { store, chatId: isolated.id }), /^Error:/);
  } finally { store.close(); }
});

test('turn search candidates and lexical scores respect project and user boundaries', () => {
  const store = new Store(':memory:');
  try {
    store.db.exec("INSERT INTO users(id,created_at) VALUES('alice',1),('bob',1)");
    const project = store.projects.create('private', 'alice')!;
    store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
    const privateChat = store.chats.create({}, 'alice')!;
    const privatePeer = store.chats.create({}, 'alice')!;
    const sharedChat = store.chats.create({}, 'alice')!;
    const otherUser = store.chats.create({}, 'bob')!;
    store.chats.organize(privateChat.id, { folder: 'private' }, 'alice');
    store.chats.organize(privatePeer.id, { folder: 'private' }, 'alice');
    for (const chat of [privateChat, privatePeer, sharedChat, otherUser]) store.messages.add(chat.id, { role: 'user', content: 'orchard evidence' });
    const peerId = store.turns.forChat(privatePeer.id)[0].id;
    const privateId = store.turns.forChat(privateChat.id)[0].id;
    const sharedId = store.turns.forChat(sharedChat.id)[0].id;
    assert.deepEqual(store.turns.ids('alice', { excludeChatId: privateChat.id }), [peerId]);
    assert.deepEqual([...store.turns.lexicalScores('alice', 'orchard', { excludeChatId: privateChat.id }).keys()], [peerId]);
    assert.deepEqual(new Set(store.turns.ids('alice', { excludeChatId: sharedChat.id })), new Set<number>());
    assert.equal(store.turns.lexicalScores('alice', 'orchard', { excludeChatId: sharedChat.id }).has(privateId), false);
    assert.equal(store.turns.ids('alice', { excludeChatId: otherUser.id }).length, 0);
    store.projects.update(project.id, { memoryMode: 'shared' }, 'alice');
    assert.ok(store.turns.ids('alice', { excludeChatId: privateChat.id }).includes(sharedId));
  } finally { store.close(); }
});

test('date-only chat search uses inclusive local days and lists attached files', async () => {
  const store = new Store(':memory:');
  try {
    const asking = store.chats.create({}, null)!;
    const inside = store.chats.create({ title: 'inside', createdAt: Date.parse('2026-01-01T22:00:00Z') }, null)!;
    const outside = store.chats.create({ title: 'outside', createdAt: Date.parse('2026-01-01T20:00:00Z') }, null)!;
    const doc = store.documents.add(inside.id, { filename: 'notes.txt', content: 'content' });
    const file = store.files.add({ projectId: null, chatId: inside.id, name: 'report.pdf', mime: 'application/pdf',
      kind: 'pdf', hash: 'b'.repeat(64), size: 4, storage: 'local', source: 'upload' }, null).file;
    const retrieval = new Retrieval(store, { mode: 'lexical' });
    const result = await callSearchChats({ after: '2026-01-02', before: '2026-01-02' },
      { store, retrieval, chatId: asking.id, timeZone: 'Europe/Istanbul' });
    assert.match(result, /2026-01-02/);
    assert.ok(result.includes(inside.id));
    assert.ok(!result.includes(outside.id));
    assert.ok(result.includes(doc.id));
    assert.ok(result.includes(file.id));
  } finally { store.close(); }
});
