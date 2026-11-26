import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { useChats } from '../web/src/stores/chats.ts';

test('overlapping sidebar loads keep the newest projects and chat list', async () => {
  const original = globalThis.fetch;
  const pending = [];
  globalThis.fetch = (url) => new Promise(resolve => pending.push({ url, resolve }));
  try {
    setActivePinia(createPinia());
    const chats = useChats();
    const first = chats.load();
    const second = chats.load();
    const answer = (call, body) => call.resolve({ ok: true, json: async () => body });
    const project = { id: 'new', name: 'Current', memoryMode: 'shared', prompt: '', chatCount: 1, fileCount: 0 };
    answer(pending[3], { chats: [{ id: 'c', title: 'Current', updated_at: 1 }] });
    answer(pending[4], { folders: ['Current'], prompts: {} });
    answer(pending[5], { projects: [project] });
    await second;
    answer(pending[0], { chats: [] }); answer(pending[1], { folders: [], prompts: {} }); answer(pending[2], { projects: [] });
    await first;
    assert.equal(chats.chats[0].id, 'c');
    assert.deepEqual(chats.folders, ['Current']);
    assert.equal(chats.projects[0].id, 'new');
  } finally { globalThis.fetch = original; }
});
