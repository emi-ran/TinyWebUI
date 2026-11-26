import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRemoteEmbedder } from '../server/retrieval/embedding.ts';
import { httpReason } from '../server/provider_diagnostics.ts';

test('provider errors are sanitized, deduplicated and recovery is logged', async () => {
  const secret = ['sk', 'exampleSecret'].join('-');
  let status = 401;
  const provider = createServer((req, res) => {
    req.resume();
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status === 200 ? { data: [{ index: 0, embedding: [1, 2] }] } : { error: { code: 'bad_key', message: `rejected ${secret} Bearer ${secret} sk-abc***xyz\nnext` } }));
  });
  await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
  const logs = []; const oldError = console.error; const oldLog = console.log;
  console.error = (line) => logs.push(line); console.log = (line) => logs.push(line);
  try {
    const embedder = createRemoteEmbedder({ embeddingBaseUrl: `http://127.0.0.1:${provider.address().port}/v1`, embeddingApiKey: secret, embeddingModel: 'test-model', embeddingDimensions: null });
    await assert.rejects(embedder.embed(['private input']));
    await assert.rejects(embedder.embed(['private input', 'another']));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /HTTP 401: bad_key/);
    assert.match(logs[0], /batch=1/);
    assert.doesNotMatch(logs[0], /exampleSecret|abc\*\*\*xyz|private input|\n/);
    status = 200;
    await embedder.embed(['private input']);
    assert.equal(logs.length, 2);
    assert.match(logs[1], /recovered/);
  } finally { console.error = oldError; console.log = oldLog; await new Promise((resolve) => provider.close(resolve)); }
});


test('provider error shapes include sanitized detail without repeating HTTP status', async () => {
  const response = (body) => new Response(JSON.stringify(body), { status: 400 });
  assert.equal(await httpReason(response([{ error: { code: 400, message: 'bad request' } }]), []), 'HTTP 400: bad request');
  assert.equal(await httpReason(response({ error: 'bad secret' }), ['secret']), 'HTTP 400: bad [redacted]');
});
