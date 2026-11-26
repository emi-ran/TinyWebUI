import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRemoteEmbedder } from '../server/retrieval/embedding.ts';
import { DEFAULTS, configProblems, publicConfig, redactSecrets } from '../server/config/config.ts';
import { Retrieval } from '../server/retrieval/retrieval.ts';
import { Store, ALL_USERS } from '../server/store/index.ts';

async function fake(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('remote embeddings batch and retry, with stable isolated vector-space keys', async () => {
  let calls = 0;
  const service = await fake(async (req, res) => {
    calls++;
    if (calls === 1) { res.writeHead(429).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(body.model, 'example-model');
    assert.equal(body.dimensions, 2);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: body.input.map((_, index) => ({ index, embedding: [index, 1] })).reverse() }));
  });
  try {
    const cfg = { ...DEFAULTS, embeddingBaseUrl: service.url, embeddingModel: 'example-model', embeddingDimensions: 2 };
    const embedder = createRemoteEmbedder(cfg);
    assert.equal((await embedder.embed(Array(33).fill('text'))).length, 33);
    assert.equal(calls, 3);
    assert.equal(embedder.key, createRemoteEmbedder({ ...cfg, embeddingApiKey: 'different' }).key);
    assert.notEqual(embedder.key, createRemoteEmbedder({ ...cfg, embeddingDimensions: 3 }).key);
    assert.notEqual(embedder.key, createRemoteEmbedder({ ...cfg, embeddingModel: 'other' }).key);
    assert.notEqual(embedder.key, createRemoteEmbedder({ ...cfg, embeddingBaseUrl: service.url + '/other' }).key);
  } finally { await service.close(); }
});

test('provider errors never expose response contents', async () => {
  const service = await fake((req, res) => res.writeHead(400).end('private provider response'));
  try {
    const embedder = createRemoteEmbedder({ ...DEFAULTS, embeddingBaseUrl: service.url, embeddingModel: 'example-model' });
    await assert.rejects(embedder.embed(['text']), (error) => !error.message.includes('private provider response') && /HTTP 400/.test(error.message));
  } finally { await service.close(); }
});

test('embedding settings are disabled by default, secrets redacted and legacy fields accepted', () => {
  assert.equal(DEFAULTS.embeddingSearch, false);
  assert.equal(DEFAULTS.embeddingMemory, false);
  assert.equal(DEFAULTS.memoryEnabled, false);
  assert.ok(configProblems({ ...DEFAULTS, embeddingDimensions: -1 }).length);
  assert.deepEqual(configProblems({ ...DEFAULTS, retrieval: { ...DEFAULTS.retrieval, modelSha256: 'old-value' } }), []);
  const cfg = { ...DEFAULTS, embeddingApiKey: 'example-secret' };
  assert.equal(publicConfig(cfg).hasEmbeddingApiKey, true);
  assert.equal('embeddingApiKey' in publicConfig(cfg), false);
  assert.equal(redactSecrets({ embeddingApiKey: cfg.embeddingApiKey }).embeddingApiKey, true);
});

test('failed remote embeddings leave lexical search available', async () => {
  const store = new Store(':memory:');
  try {
    const chat = store.chats.create({}, ALL_USERS);
    const doc = store.documents.add(chat.id, { filename: 'notes.txt', content: 'The kitten sleeps in the library.' });
    const embedder = { key: 'failing', embed: async () => { throw new Error('provider failed'); } };
    const retrieval = new Retrieval(store, { ...DEFAULTS.retrieval, mode: 'hybrid' }, embedder);
    const hits = await retrieval.search('documents', { docId: doc.id }, 'kitten');
    assert.ok(hits.some((hit) => hit.body.includes('kitten')));
    await Promise.allSettled([...retrieval.pending.values()]);
    assert.match(retrieval.fallback, /lexical/);
  } finally { store.close(); }
});

test('backfill stops an old pass after the embedder changes', async () => {
  const store = new Store(':memory:');
  try {
    const chat = store.chats.create({}, ALL_USERS);
    const first = store.documents.add(chat.id, { filename: 'first.txt', content: 'first document' });
    store.documents.add(chat.id, { filename: 'second.txt', content: 'second document' });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    let calls = 0;
    const old = { key: 'old', embed: async (texts) => { calls++; await gate; return texts.map(() => new Float32Array([1])); } };
    const next = { key: 'new', embed: async (texts) => texts.map(() => new Float32Array([1])) };
    const retrieval = new Retrieval(store, { ...DEFAULTS.retrieval, mode: 'hybrid' }, old);
    const running = retrieval.backfill();
    retrieval.configure(DEFAULTS.retrieval, next);
    release();
    await running;
    assert.equal(calls, 1);
    await retrieval.backfill();
    assert.ok(store.embeddings.vectors('documents', next.key, store.documents.passages(first.id).map((p) => p.rowid)).size);
  } finally { store.close(); }
});


test('embedding rows accept omitted indices and reject invalid indices or vectors', async () => {
  let data;
  const service = await fake((_req, res) => res.end(JSON.stringify({ data })));
  try {
    const embedder = createRemoteEmbedder({ ...DEFAULTS, embeddingBaseUrl: service.url, embeddingModel: 'm' });
    data = [{ embedding: [1, 2] }, { index: 1, embedding: [3, 4] }];
    assert.deepEqual((await embedder.embed(['a', 'b'])).map(v => Array.from(v)), [[1, 2], [3, 4]]);
    data = [{ embedding: [1, 2] }, { embedding: [3, 4] }];
    assert.deepEqual((await embedder.embed(['a', 'b'])).map(v => Array.from(v)), [[1, 2], [3, 4]]);
    data = [{ index: 'private', embedding: [1] }];
    await assert.rejects(embedder.embed(['a']), /bad index.*index:string.*embedding:array/);
    data = [{ index: 0, embedding: 'private' }];
    await assert.rejects(embedder.embed(['a']), /bad vector.*index:number.*embedding:string/);
    data = [{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }];
    await assert.rejects(embedder.embed(['a', 'b']), /indices or dimensions/);
  } finally { await service.close(); }
});
