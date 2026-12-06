import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, ALL_USERS } from '../server/store/index.ts';

function seed() {
  const store = new Store(':memory:');
  const keep = store.chats.create({ id: 'keep', title: 'kept' }, null)!;
  const gone = store.chats.create({ id: 'gone', title: 'secret', temporary: true }, null)!;
  store.messages.add(keep.id, { role: 'user', content: 'the pelican question' });
  store.messages.add(gone.id, { role: 'user', content: 'the pelican secret' });
  return { store, keep, gone };
}

test('a temporary chat is flagged, and hidden from the list, backups and every search', () => {
  const { store, keep, gone } = seed();
  try {
    assert.equal(keep.temporary, 0);
    assert.equal(gone.temporary, 1);
    assert.deepEqual(store.chats.list(50, null).map((c) => c.id), ['keep']);
    assert.deepEqual(store.chats.allFor(null).map((c) => c.id), ['keep']);
    assert.deepEqual(store.search.chats('pelican', 10, null).map((h) => h.chatId), ['keep']);
    assert.equal(store.turns.ids(null).length, 1);
    assert.equal(store.turns.lexicalScores(null, 'pelican').size, 1);
    // Still reachable by id: the page that owns it keeps using it until it leaves.
    assert.equal(store.chats.get('gone', null)!.temporary, 1);
  } finally { store.close(); }
});

test('an upload that made the chat first can still make it temporary, once', () => {
  const store = new Store(':memory:');
  try {
    store.chats.create({ id: 'a' }, null);
    assert.equal(store.chats.markTemporary('a', null)!.temporary, 1);
    assert.equal(store.chats.list(50, null).length, 0);
    assert.equal(store.chats.markTemporary('missing', null), null);
  } finally { store.close(); }
});

test('purging removes only the temporary chats that were abandoned', () => {
  const { store } = seed();
  try {
    assert.equal(store.purgeTemporary(0), 0, 'nothing is older than the epoch');
    assert.equal(store.purgeTemporary(Date.now() + 1000), 1);
    assert.equal(store.chats.byId('gone'), null);
    assert.equal(store.messages.list('gone').length, 0);
    assert.ok(store.chats.byId('keep'));
    assert.ok(store.chats.get('keep', ALL_USERS));
  } finally { store.close(); }
});
