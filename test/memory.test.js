import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, ALL_USERS } from '../server/store/index.ts';
import { callMemory, MEMORY_RECALL, MEMORY_LIST, MEMORY_SAVE, MEMORY_UPDATE, promptProfiles } from '../server/tools/memory_tool.ts';
import { ProfileBudgetError } from '../server/store/memory.ts';
import { buildBackup, importBackup, BackupError } from '../server/transfer/backup.ts';
import { DEFAULTS, configProblems } from '../server/config/config.ts';

const PROFILE_BUDGET = 4000;

function fixture() {
  const store = new Store(':memory:', { profileMemoryLimit: () => PROFILE_BUDGET });
  store.users.ensureOwner('alice'); store.users.ensureOwner('bob');
  return store;
}

test('memory store isolates users, deduplicates and scopes every mutation', () => {
  const store = fixture();
  try {
    const a = store.memories.save('Prefers dark mode', 'profile', 'alice');
    assert.equal(store.memories.save('prefers dark mode!', 'profile', 'alice').duplicate, true);
    store.memories.save('Prefers dark mode', 'profile', 'bob');
    assert.equal(store.memories.get(a.memory.id, 'bob'), null);
    assert.equal(store.memories.update(a.memory.id, { content: 'changed' }, 'bob'), null);
    assert.equal(store.memories.delete(a.memory.id, 'bob'), false);
    assert.equal(store.memories.list(ALL_USERS).length, 0);
    assert.equal(store.memories.deleteAll('bob'), 1);
    assert.equal(store.memories.list('alice').length, 1);
    store.memories.save('Alice likes Bob', 'episodic', 'alice');
    assert.equal(store.memories.save('Bob likes Alice', 'episodic', 'alice').duplicate, false);
  } finally { store.close(); }
});

test('recall includes profiles, uses lexical fallback, and accepts an injected semantic embedder', async () => {
  const store = fixture();
  try {
    store.memories.save('Uses metric units', 'profile', 'alice');
    store.memories.save('Likes astronomy', 'episodic', 'alice');
    store.memories.save('Enjoys cycling', 'episodic', 'alice');
    const ctx = { store, userId: 'alice', budget: 8000 };
    const broken = { key: 'broken', embed: async () => { throw new Error('offline'); } };
    const lexical = JSON.parse(await callMemory(MEMORY_RECALL, { query: 'astronomy' }, ctx, broken));
    assert.deepEqual(new Set(lexical.memories.map((m) => m.content)), new Set(['Uses metric units', 'Likes astronomy']));
    const embedder = { key: 'test', embed: async (texts) => texts.map((t) => new Float32Array(t.includes('cycling') || t === 'bicycle' ? [1, 0] : [0, 1])) };
    const semantic = JSON.parse(await callMemory(MEMORY_RECALL, { query: 'bicycle' }, ctx, embedder));
    assert.ok(semantic.memories.some((m) => m.content === 'Enjoys cycling'));
    assert.equal(JSON.parse(await callMemory(MEMORY_RECALL, { query: '' }, ctx)).memories.length, 3);
  } finally { store.close(); }
});

test('memory backup is validated, isolated and never overwrites existing records', () => {
  const store = fixture();
  try {
    const original = store.memories.save('Likes tea', 'profile', 'alice').memory;
    const doc = buildBackup(store, [], { userId: 'alice', app: 'test', parts: { folders: false, automations: false, memories: true, preferences: null } });
    const opts = { userId: 'bob', folders: false, automations: false, instructions: false, memories: true, themeAllowed: null };
    importBackup(store, doc, opts); importBackup(store, doc, opts);
    assert.equal(store.memories.list('bob').length, 1);
    assert.notEqual(store.memories.list('bob')[0].id, original.id);
    assert.throws(() => importBackup(store, { ...doc, memories: [{ ...original, kind: 'invalid' }] }, opts), BackupError);
    assert.equal(store.memories.list('alice')[0].content, 'Likes tea');
  } finally { store.close(); }
});

test('vectors are keyed, reused and invalidated when content changes', async () => {
  const store = fixture();
  try {
    const memory = store.memories.save('Enjoys cycling', 'episodic', 'alice').memory;
    const calls = [];
    const embedder = { key: 'model-a', embed: async (texts) => { calls.push(texts); return texts.map(() => new Float32Array([1, 0])); } };
    const ctx = { store, userId: 'alice', budget: 8000 };
    await callMemory(MEMORY_RECALL, { query: 'bike' }, ctx, embedder);
    await callMemory(MEMORY_RECALL, { query: 'bike' }, ctx, embedder);
    assert.equal(calls.filter((texts) => texts.includes('Enjoys cycling')).length, 1);
    assert.equal(store.memories.vector(memory, 'model-b', 'alice'), null);
    store.memories.update(memory.id, { content: 'Enjoys running' }, 'alice');
    assert.equal(store.memories.setVector(memory, 'model-a', [1, 0], 'alice'), false);
  } finally { store.close(); }
});

test('recall uses its own budget regardless of the context expansion budget', async () => {
  const store = fixture();
  try {
    const profile = store.memories.save('A long profile fact about the user', 'profile', 'alice').memory;
    store.memories.save('An episode', 'episodic', 'alice');
    for (const budget of [0, 1, 2, 20, 80, 8000]) {
      const output = await callMemory(MEMORY_RECALL, {}, { store, userId: 'alice', budget });
      assert.ok(output.length <= 8000);
      assert.ok(JSON.parse(output).memories.some((m) => m.id === profile.id));
    }
  } finally { store.close(); }
});

test('profile quota applies to saves and updates without changing existing data', async () => {
  const store = fixture();
  try {
    const profile = store.memories.save('x'.repeat(3500), 'profile', 'alice').memory;
    const episode = store.memories.save('y'.repeat(500), 'episodic', 'alice').memory;
    assert.throws(() => store.memories.save('z'.repeat(500), 'profile', 'alice'), ProfileBudgetError);
    assert.throws(() => store.memories.update(episode.id, { kind: 'profile' }, 'alice'), ProfileBudgetError);
    assert.equal(store.memories.get(episode.id, 'alice').kind, 'episodic');
    assert.equal(store.memories.get(profile.id, 'alice').content, profile.content);
    assert.match(await callMemory(MEMORY_SAVE, { content: 'z'.repeat(500), kind: 'profile' }, { store, userId: 'alice', budget: 8000 }), /profile memory limit/i);
    assert.match(await callMemory(MEMORY_UPDATE, { id: episode.id, kind: 'profile' }, { store, userId: 'alice', budget: 8000 }), /profile memory limit/i);
    assert.equal(store.memories.save('z'.repeat(500), 'profile', 'bob').duplicate, false);
    assert.ok(JSON.stringify(store.memories.list('alice').filter((m) => m.kind === 'profile')).length <= PROFILE_BUDGET);
  } finally { store.close(); }
});

test('profile quota measures escaped serialized content at the exact boundary', () => {
  const store = fixture();
  try {
    const metadata = { id: 'boundary', createdAt: 1, updatedAt: 1 };
    const base = { id: metadata.id, content: '', kind: 'profile', createdAt: 1, updatedAt: 1 };
    const room = PROFILE_BUDGET - JSON.stringify([base]).length;
    const content = '"'.repeat(Math.floor(room / 2)) + 'x'.repeat(room % 2);
    const saved = store.memories.save(content, 'profile', 'alice', metadata).memory;
    assert.equal(JSON.stringify([saved]).length, PROFILE_BUDGET);
    assert.throws(() => store.memories.update(saved.id, { content: content + 'x' }, 'alice'), ProfileBudgetError);
    assert.equal(store.memories.get(saved.id, 'alice').content, content);
  } finally { store.close(); }
});

test('legacy over-limit profiles remain intact and can be reduced', async () => {
  const store = fixture();
  try {
    const profile = store.memories.save('short', 'profile', 'alice').memory;
    store.db.prepare('UPDATE memories SET content = ? WHERE id = ?').run('a'.repeat(PROFILE_BUDGET + 100), profile.id);
    assert.match(await callMemory(MEMORY_RECALL, {}, { store, userId: 'alice', budget: 8000 }), /"memories"/);
    store.db.prepare('UPDATE memories SET content = ? WHERE id = ?').run('a'.repeat(8000), profile.id);
    const failure = await callMemory(MEMORY_RECALL, {}, { store, userId: 'alice', budget: 1 });
    assert.match(failure, /^Error:.*recall budget/);
    assert.ok(failure.length <= 8000);
    assert.throws(() => store.memories.save('another', 'profile', 'alice'), ProfileBudgetError);
    assert.equal(store.memories.update(profile.id, { content: 'a'.repeat(PROFILE_BUDGET) }, 'alice').content.length, PROFILE_BUDGET);
  } finally { store.close(); }
});

test('backup reports quota skips and permits later retry without data loss', () => {
  const store = fixture();
  try {
    store.memories.save('a'.repeat(3500), 'profile', 'alice');
    store.memories.save('b'.repeat(500), 'profile', 'bob');
    const doc = buildBackup(store, [], { userId: 'bob', app: 'test', parts: { folders: false, automations: false, memories: true, preferences: null } });
    const opts = { userId: 'alice', folders: false, automations: false, instructions: false, memories: true, themeAllowed: null };
    const result = importBackup(store, doc, opts);
    assert.match(result.notes.join(' '), /1 profile memories were skipped/i);
    assert.equal(store.memories.list('alice').length, 1);
    store.memories.deleteAll('alice');
    importBackup(store, doc, opts);
    assert.equal(store.memories.list('alice')[0].content, 'b'.repeat(500));
  } finally { store.close(); }
});

test('backup restores similar but distinct memories without losing either', () => {
  const store = fixture();
  try {
    const original = store.memories.save('Likes tea', 'profile', 'alice').memory;
    const doc = buildBackup(store, [], { userId: 'alice', app: 'test', parts: { folders: false, automations: false, memories: true, preferences: null } });
    store.memories.save('likes tea!', 'profile', 'bob');
    const opts = { userId: 'bob', folders: false, automations: false, instructions: false, memories: true, themeAllowed: null };
    importBackup(store, doc, opts);
    importBackup(store, doc, opts);
    assert.equal(store.memories.list('bob').length, 2);
    assert.equal(store.memories.get(original.id, 'alice').content, 'Likes tea');
  } finally { store.close(); }
});

test('profile limit changes take effect on save and recall', async () => {
  let limit = 1000;
  const store = new Store(':memory:', { profileMemoryLimit: () => limit });
  try {
    store.memories.save('a'.repeat(800), 'profile', null);
    assert.throws(() => store.memories.save('b'.repeat(800), 'profile', null), ProfileBudgetError);
    limit = 3000;
    store.memories.save('b'.repeat(800), 'profile', null);
    assert.equal(JSON.parse(await callMemory(MEMORY_RECALL, {}, { store, userId: null, budget: 1 })).memories.length, 2);
  } finally { store.close(); }
});

test('profile limit config validates its range and integer values', () => {
  assert.equal(DEFAULTS.profileMemoryLimit, 16000);
  for (const value of [1000, 16000, 100000]) assert.deepEqual(configProblems({ profileMemoryLimit: value }), []);
  for (const value of [999, 100001, 1000.5, '16000']) assert.ok(configProblems({ profileMemoryLimit: value }).some((p) => p.includes('profileMemoryLimit')));
});

test('chat recall omits only profile facts provided in its prompt', async () => {
  const store = fixture();
  try {
    const old = store.memories.save('old fact', 'profile', 'alice', { createdAt: 1 }).memory;
    const late = store.memories.save('new fact', 'profile', 'alice', { createdAt: 3 }).memory;
    const episode = store.memories.save('past event', 'episodic', 'alice', { createdAt: 1 }).memory;
    const chat = store.chats.create({ title: 'test', createdAt: 2 }, 'alice');
    const snapshot = { cutoff: 2, ids: promptProfiles(store.memories.visible('alice', null), 2).map(m => m.id) };
    const ctx = { store, userId: 'alice', chatId: chat.id, budget: 1, promptProfiles: snapshot };
    assert.deepEqual(new Set(JSON.parse(await callMemory(MEMORY_RECALL, {}, ctx)).memories.map(m => m.id)), new Set([late.id, episode.id]));
    assert.ok(JSON.parse(await callMemory(MEMORY_LIST, {}, ctx)).memories.some(m => m.id === old.id));
    assert.ok(JSON.parse(await callMemory(MEMORY_RECALL, {}, { store, userId: 'alice', budget: 1 })).memories.some(m => m.id === old.id));
  } finally { store.close(); }
});
