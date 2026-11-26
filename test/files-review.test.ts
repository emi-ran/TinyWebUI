import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../server/store/index.ts';
import { fileKind } from '../shared/files.ts';

test('extensionless file names are not extensions', () => {
  assert.equal(fileKind('application/octet-stream', 'pdf'), 'other');
  assert.equal(fileKind('application/octet-stream', 'example.pdf'), 'pdf');
});

test('merging a duplicate retains advanced empty pages and a missing chat reference', () => {
  const store = new Store(':memory:');
  try {
    const project = store.projects.create('project', null)!;
    const chat = store.chats.create({}, null)!;
    const input = { name: 'x.pdf', mime: 'application/pdf', kind: 'pdf' as const, hash: 'd'.repeat(64), size: 1, storage: 'local' as const, source: 'upload' as const };
    const survivor = store.files.add({ ...input, projectId: null }, null).file;
    const source = store.files.add({ ...input, projectId: project.id, chatId: chat.id }, null).file;
    store.files.upsertPage(survivor.id, { page: 1, status: 'read' }, null);
    store.files.upsertPage(source.id, { page: 1, status: 'pending' }, null);
    store.files.upsertPage(survivor.id, { page: 2, status: 'pending' }, null);
    store.files.upsertPage(source.id, { page: 2, status: 'read' }, null);
    store.files.upsertPage(survivor.id, { page: 3, status: 'read' }, null);
    store.files.upsertPage(source.id, { page: 3, status: 'pending', text: 'recovered' }, null);
    assert.equal(store.files.move(source.id, null, null), true);
    assert.equal(store.files.get(survivor.id, null)!.chat_id, chat.id);
    assert.deepEqual(store.files.pageStatuses(survivor.id, null).map(p => p.status), ['read', 'read', 'read']);
    assert.equal(store.files.getPage(survivor.id, 3, null)!.text, 'recovered');
  } finally { store.close(); }
});
