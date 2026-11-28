import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store/index.ts';
import { Retrieval } from '../server/retrieval/retrieval.ts';
import { callMemory, MEMORY_SAVE, MEMORY_LIST, MEMORY_UPDATE, MEMORY_DELETE } from '../server/tools/memory_tool.ts';
import { callSearchChats } from '../server/tools/chat_search_tool.ts';
import { callReadDocument } from '../server/tools/document_tool.ts';

function setup() {
  const store = new Store(':memory:');
  for (const id of ['alice', 'bob']) store.db.prepare("INSERT INTO users (id, role, status, created_at) VALUES (?, 'user', 'approved', 0)").run(id);
  const project = store.projects.create('Private', 'alice')!;
  store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
  const privateChat = store.chats.create({ title: 'private' }, 'alice')!;
  const sharedChat = store.chats.create({ title: 'shared' }, 'alice')!;
  const otherChat = store.chats.create({ title: 'other' }, 'bob')!;
  store.chats.organize(privateChat.id, { folder: 'Private' }, 'alice');
  return { store, project, privateChat, sharedChat, otherChat };
}

test('memory tools enforce project visibility, writes, mutations and mode changes', async () => {
  const { store, project, privateChat, sharedChat, otherChat } = setup();
  try {
    const ctx = (chatId: string, userId = 'alice') => ({ store, chatId, userId, budget: 8000 });
    const save = async (chatId: string, content: string) => JSON.parse(await callMemory(MEMORY_SAVE, { content, kind: 'episodic' }, ctx(chatId))).memory.id as string;
    const secret = await save(privateChat.id, 'private memory');
    const shared = await save(sharedChat.id, 'shared memory');
    const list = async (id: string) => (await callMemory(MEMORY_LIST, {}, ctx(id)));
    assert.match(await list(privateChat.id), /private memory/);
    assert.doesNotMatch(await list(privateChat.id), /shared memory/);
    assert.doesNotMatch(await list(sharedChat.id), /private memory/);
    assert.match(await list(sharedChat.id), /shared memory/);
    assert.match(await callMemory(MEMORY_UPDATE, { id: secret, content: 'stolen' }, ctx(sharedChat.id)), /not found/);
    assert.deepEqual(JSON.parse(await callMemory(MEMORY_DELETE, { id: secret }, ctx(sharedChat.id))), { deleted: false });
    assert.match(await callMemory(MEMORY_LIST, {}, ctx(otherChat.id)), /not found/);
    assert.equal(store.memories.listWithProjects('alice').find((m) => m.id === secret)?.projectName, 'Private');
    store.projects.update(project.id, { memoryMode: 'shared' }, 'alice');
    assert.match(await list(sharedChat.id), /private memory/);
    assert.match(await list(privateChat.id), /shared memory/);
    store.projects.update(project.id, { memoryMode: 'isolated' }, 'alice');
    assert.doesNotMatch(await list(sharedChat.id), /private memory/);
    assert.ok(store.memories.get(shared, 'alice'));
  } finally { store.close(); }
});

test('search candidates and document ids respect project and user isolation', async () => {
  const { store, privateChat, sharedChat, otherChat } = setup();
  try {
    const privatePeer = store.chats.create({ title: 'private peer' }, 'alice')!;
    store.chats.organize(privatePeer.id, { folder: 'Private' }, 'alice');
    for (const chat of [privateChat, privatePeer, sharedChat, otherChat]) store.messages.add(chat.id, { role: 'user', content: 'needle topic' });
    const doc = store.documents.add(privatePeer.id, { filename: 'private.txt', content: 'secret contents' });
    const otherDoc = store.documents.add(otherChat.id, { filename: 'other.txt', content: 'other secret' });
    const r = new Retrieval(store, { mode: 'lexical' });
    const find = (chatId: string) => callSearchChats({ query: 'needle' }, { store, retrieval: r, chatId });
    const inside = await find(privateChat.id);
    assert.ok(inside.includes(privatePeer.id)); assert.ok(!inside.includes(sharedChat.id)); assert.ok(!inside.includes(otherChat.id));
    const outside = await find(sharedChat.id);
    assert.ok(!outside.includes(privatePeer.id)); assert.ok(!outside.includes(otherChat.id));
    assert.match(await callReadDocument({ document_id: doc.id }, { store, chatId: privateChat.id }), /secret contents/);
    assert.doesNotMatch(await callReadDocument({ document_id: doc.id }, { store, chatId: sharedChat.id }), /secret contents/);
    assert.doesNotMatch(await callReadDocument({ document_id: otherDoc.id }, { store, chatId: privateChat.id }), /other secret/);
    const ids = store.turns.ids('alice', { excludeChatId: sharedChat.id });
    assert.ok(ids.every((id) => store.turns.byIds([id]).get(id)?.chatId !== privatePeer.id));
  } finally { store.close(); }
});

test('date range uses the turn time zone and lists attached document ids', async () => {
  const { store, sharedChat } = setup();
  try {
    const earlier = store.chats.create({ title: 'boundary', createdAt: Date.parse('2026-03-01T23:30:00Z') }, 'alice')!;
    store.messages.add(earlier.id, { role: 'user', content: 'needle' });
    store.db.prepare('UPDATE messages SET created_at = ? WHERE chat_id = ?').run(Date.parse('2026-03-01T23:30:00Z'), earlier.id);
    const doc = store.documents.add(earlier.id, { filename: 'notes.txt', content: 'notes' });
    const r = new Retrieval(store, { mode: 'lexical' });
    const ctx = { store, chatId: sharedChat.id, retrieval: r, timeZone: 'Europe/Istanbul' };
    const output = await callSearchChats({ after: '2026-03-02', before: '2026-03-02' }, ctx);
    assert.match(output, /boundary/); assert.match(output, /2026-03-02/); assert.ok(output.includes(doc.id));
    assert.match(await callSearchChats({ query: 'needle', after: '2026-03-02', before: '2026-03-02' }, ctx), /boundary/);
    assert.doesNotMatch(await callSearchChats({ after: '2026-03-01', before: '2026-03-01' }, ctx), /boundary/);
    assert.match(await callSearchChats({ after: '2026-02-30' }, ctx), /Error/);
    assert.match(await callSearchChats({ query: 'needle', after: '', before: null }, ctx), /boundary/);
  } finally { store.close(); }
});

test('project delete is atomic and preserves shared memories when files move', () => {
  const { store, project, privateChat } = setup();
  try {
    const add = (hash: string) => store.files.add({ projectId: project.id, name: 'file.txt', mime: 'text/plain', kind: 'text', hash: hash.repeat(64), size: 1, storage: 'local', source: 'upload' }, 'alice').file;
    const file = add('a');
    store.memories.save('private', 'episodic', 'alice', { projectId: project.id });
    const original = store.files.removeByProject.bind(store.files);
    store.files.removeByProject = (id, owner) => { original(id, owner); throw new Error('simulated failure'); };
    assert.throws(() => store.projects.delete(project.id, 'delete', 'alice'), /simulated failure/);
    assert.ok(store.files.get(file.id, 'alice')); assert.ok(store.projects.get(project.id, 'alice'));
    assert.equal(store.chats.get(privateChat.id, 'alice')!.folder, 'Private');
    store.files.removeByProject = original;
    store.projects.update(project.id, { memoryMode: 'shared' }, 'alice');
    assert.ok(store.projects.delete(project.id, 'move', 'alice'));
    assert.equal(store.files.get(file.id, 'alice')!.project_id, null);
    assert.equal(store.chats.get(privateChat.id, 'alice')!.folder, null);
    assert.match(JSON.stringify(store.memories.visible('alice', null)), /private/);
  } finally { store.close(); }
});

test('forks and moved chats use their current project without moving memories', async () => {
  const { store, privateChat, sharedChat } = setup();
  try {
    const context = (id: string) => ({ store, chatId: id, userId: 'alice', budget: 8000 });
    await callMemory(MEMORY_SAVE, { content: 'private fork fact', kind: 'episodic' }, context(privateChat.id));
    await callMemory(MEMORY_SAVE, { content: 'global fork fact', kind: 'episodic' }, context(sharedChat.id));
    const fork = store.chats.fork(privateChat.id, -1, { userId: 'alice', withFiles: false })!.chat;
    assert.match(await callMemory(MEMORY_LIST, {}, context(fork.id)), /private fork fact/);
    assert.doesNotMatch(await callMemory(MEMORY_LIST, {}, context(fork.id)), /global fork fact/);
    store.chats.organize(fork.id, { folder: null }, 'alice');
    assert.match(await callMemory(MEMORY_LIST, {}, context(fork.id)), /global fork fact/);
    assert.doesNotMatch(await callMemory(MEMORY_LIST, {}, context(fork.id)), /private fork fact/);
    assert.match(await callMemory(MEMORY_LIST, {}, context(privateChat.id)), /private fork fact/);
  } finally { store.close(); }
});

test('backups preserve isolated memory scope and skip unsafe project matches', async () => {
  const { buildBackup, importBackup, readBackup } = await import('../server/transfer/backup.ts');
  const source = setup();
  const dest = new Store(':memory:');
  try {
    source.store.projects.update(source.project.id, { fileAccess: 'isolated' }, 'alice');
    source.store.memories.save('isolated backup', 'episodic', 'alice', { projectId: source.project.id });
    source.store.memories.save('global backup', 'episodic', 'alice');
    const backup = buildBackup(source.store, [source.privateChat], { userId: 'alice', app: 'test', parts: { folders: true, memories: true, automations: false, preferences: null } });
    const opts = { userId: null, folders: true, memories: true, automations: false, instructions: false, themeAllowed: null };
    importBackup(dest, backup, opts);
    const project = dest.projects.getByName('Private', null)!;
    assert.equal(project.memory_mode, 'isolated');
    assert.equal(project.file_access, 'isolated');
    assert.match(JSON.stringify(dest.memories.visible(null, project.id)), /isolated backup/);
    assert.doesNotMatch(JSON.stringify(dest.memories.visible(null, null)), /isolated backup/);
    assert.match(JSON.stringify(dest.memories.visible(null, null)), /global backup/);
    const conflict = new Store(':memory:');
    try {
      conflict.projects.create('Private', null);
      const result = importBackup(conflict, backup, opts);
      assert.ok(result.notes.some((note) => /1 project memories were skipped/.test(note)));
      assert.doesNotMatch(JSON.stringify(conflict.memories.list(null)), /isolated backup/);
      assert.equal(conflict.projects.getByName('Private', null)!.memory_mode, 'shared');
    } finally { conflict.close(); }
    assert.throws(() => readBackup({ ...backup, memories: [{ ...backup.memories![0], projectId: {} }] }), /project id/);
    const noFolders = new Store(':memory:');
    try {
      const result = importBackup(noFolders, backup, { ...opts, folders: false });
      assert.ok(result.notes.some((note) => /1 project memories were skipped/.test(note)));
      assert.doesNotMatch(JSON.stringify(noFolders.memories.list(null)), /isolated backup/);
    } finally { noFolders.close(); }
  } finally { source.store.close(); dest.close(); }
});

test('isolated and shared profiles have independent visible quotas', async () => {
  const { store, privateChat, sharedChat } = setup();
  try {
    const ctx = (id: string) => ({ store, chatId: id, userId: 'alice', budget: 8000 });
    const privateResult = await callMemory(MEMORY_SAVE, { content: 'a'.repeat(2400), kind: 'profile' }, ctx(privateChat.id));
    const sharedResult = await callMemory(MEMORY_SAVE, { content: 'b'.repeat(2400), kind: 'profile' }, ctx(sharedChat.id));
    assert.doesNotMatch(privateResult, /^Error/); assert.doesNotMatch(sharedResult, /^Error/);
  } finally { store.close(); }
});

test('cascading file deletion unlinks document references', () => {
  const { store, project, otherChat } = setup();
  try {
    const doc = store.documents.add(otherChat.id, { filename: 'cascade.txt', content: 'text' });
    const file = store.files.add({ projectId: project.id, name: 'cascade.txt', mime: 'text/plain', kind: 'text', hash: 'f'.repeat(64), size: 4, storage: 'local', source: 'upload' }, 'alice').file;
    store.db.prepare('UPDATE documents SET file_id = ? WHERE id = ?').run(file.id, doc.id);
    store.db.prepare("DELETE FROM users WHERE id = 'alice'").run();
    assert.equal(store.db.prepare('SELECT file_id FROM documents WHERE id = ?').get(doc.id)?.file_id, null);
  } finally { store.close(); }
});

test('unattended tool execution carries the chat scope for both memory modes', async () => {
  const { DEFAULTS } = await import('../server/config/config.ts');
  const { toolExecutor } = await import('../server/chat/tool_executor.ts');
  const { store, privateChat, sharedChat } = setup();
  try {
    const hub = {
      isLocal: () => true,
      isGated: () => false,
      executionMode: () => 'sequential',
      call: (name: string, args: Record<string, unknown>, ctx: any) => callMemory(name, args, ctx)
    };
    for (const [chat, fact] of [[privateChat, 'automated private'], [sharedChat, 'automated shared']] as const) {
      const executor = toolExecutor({ cfg: DEFAULTS, chatId: chat.id, userId: 'alice', store, hub: hub as any, emit: () => {}, unattended: true, approve: null, askUser: null, footer: () => '', hooks: {} });
      await executor.execute([{ id: `call-${chat.id}`, type: 'function', function: { name: MEMORY_SAVE, arguments: JSON.stringify({ content: fact, kind: 'episodic' }) } }], { round: 1 });
    }
    const privateList = await callMemory(MEMORY_LIST, {}, { store, chatId: privateChat.id, userId: 'alice', budget: 8000 });
    const sharedList = await callMemory(MEMORY_LIST, {}, { store, chatId: sharedChat.id, userId: 'alice', budget: 8000 });
    assert.match(privateList, /automated private/); assert.doesNotMatch(privateList, /automated shared/);
    assert.match(sharedList, /automated shared/); assert.doesNotMatch(sharedList, /automated private/);
  } finally { store.close(); }
});

test('date-only search ranks the own project first before the limit, within the same visibility', async () => {
  const { store, sharedChat } = setup();
  try {
    store.projects.create('Work', 'alice');
    const asking = store.chats.create({ title: 'asking', createdAt: Date.parse('2026-03-10T12:00:00Z') }, 'alice')!;
    store.chats.organize(asking.id, { folder: 'Work' }, 'alice');
    const ownOld = store.chats.create({ title: 'own old', createdAt: Date.parse('2026-03-02T12:00:00Z') }, 'alice')!;
    store.chats.organize(ownOld.id, { folder: 'Work' }, 'alice');
    const newer1 = store.chats.create({ title: 'newer one', createdAt: Date.parse('2026-03-20T12:00:00Z') }, 'alice')!;
    const newer2 = store.chats.create({ title: 'newer two', createdAt: Date.parse('2026-03-21T12:00:00Z') }, 'alice')!;
    const isolatedNewest = store.chats.create({ title: 'isolated newest', createdAt: Date.parse('2026-03-25T12:00:00Z') }, 'alice')!;
    store.chats.organize(isolatedNewest.id, { folder: 'Private' }, 'alice');
    const bobChat = store.chats.create({ title: 'bob newest', createdAt: Date.parse('2026-03-26T12:00:00Z') }, 'bob')!;
    const r = new Retrieval(store, { mode: 'lexical' });
    const output = await callSearchChats({ after: '2026-03-01', before: '2026-03-31', limit: 2 }, { store, retrieval: r, chatId: asking.id, timeZone: 'UTC' });
    assert.ok(output.includes(ownOld.id), 'own project chat must not be cut off by newer chats');
    assert.ok(output.indexOf(ownOld.id) < output.indexOf(newer2.id), 'own project comes before others');
    assert.doesNotMatch(output, new RegExp(newer1.id));
    assert.doesNotMatch(output, new RegExp(isolatedNewest.id));
    assert.doesNotMatch(output, new RegExp(bobChat.id));
    assert.doesNotMatch(output, new RegExp(sharedChat.id));
  } finally { store.close(); }
});

test('version 1 memory backups remain importable without project metadata', async () => {
  const { importBackup } = await import('../server/transfer/backup.ts');
  const store = new Store(':memory:');
  try {
    const backup = { format: 'tinywebui-backup', version: 1, chats: [], memories: [{ id: 'old', content: 'legacy', kind: 'episodic', createdAt: 1, updatedAt: 1 }] };
    importBackup(store, backup, { userId: null, folders: true, memories: true, automations: false, instructions: false, themeAllowed: null });
    assert.match(JSON.stringify(store.memories.visible(null, null)), /legacy/);
  } finally { store.close(); }
});
