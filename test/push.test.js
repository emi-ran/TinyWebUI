import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Store } from '../server/store/index.ts';
import { DEFAULTS, createConfigSource } from '../server/config/config.ts';
import { createRuns } from '../server/chat/runs.ts';
import { pushRoutes } from '../server/routes/push.ts';
import { validateEndpoint } from '../server/push.ts';

const key = Buffer.alloc(65, 4).toString('base64url');
const authKey = Buffer.alloc(16, 7).toString('base64url');

test('subscription routes enforce ownership, validate endpoints and persist VAPID keys', async () => {
  const store = new Store(':memory:');
  const source = createConfigSource({ configFile: false, config: {} });
  const routes = pushRoutes({ store, source });
  const server = createServer(async (req, res) => {
    const route = routes.find(r => r.method === req.method && r.path.test(req.url));
    await route.handle({ req, res, auth: { userId: req.headers['x-user'] || null }, params: [], url: new URL(req.url, 'http://localhost') });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, method, user, body) => fetch(url + path, { method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body && JSON.stringify(body) });
  try {
    const a = store.users.provision({ externalId: 'a', role: 'user', status: 'approved' }).user.id;
    const b = store.users.provision({ externalId: 'b', role: 'user', status: 'approved' }).user.id;
    const endpoint = 'https://8.8.8.8/push';
    const body = { endpoint, keys: { p256dh: key, auth: authKey } };
    assert.equal((await call('/api/push/subscriptions', 'POST', a, body)).status, 200);
    assert.equal((await call('/api/push/subscriptions', 'DELETE', b, { endpoint })).status, 200);
    assert.equal(store.push.list(a).length, 1);
    assert.equal((await call('/api/push/subscriptions', 'POST', b, body)).status, 200);
    assert.equal(store.push.list(a).length, 0);
    assert.equal(store.push.list(b).length, 1);
    assert.equal((await call('/api/push/subscriptions', 'DELETE', b, { endpoint })).status, 200);
    assert.equal(store.push.list(b).length, 0);
    for (const endpoint of ['http://8.8.8.8/', 'https://127.0.0.1/', 'https://[::1]/', 'https://169.254.169.254/', 'https://10.0.0.1/']) {
      assert.equal(await validateEndpoint(endpoint), false);
      assert.equal((await call('/api/push/subscriptions', 'POST', a, { ...body, endpoint })).status, 400);
    }
    const first = await (await call('/api/push', 'GET', a)).json();
    assert.deepEqual(await (await call('/api/push', 'GET', a)).json(), first);
  } finally { await new Promise(r => server.close(r)); store.close(); }
});

test('only eligible completed runs notify, including failure and queued follow-up', async () => {
  let fail = false;
  const provider = createServer((req, res) => { req.resume(); req.on('end', () => setTimeout(() => {
    if (fail) { res.writeHead(400); res.end('bad request'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"hello"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  }, 30)); });
  await new Promise(r => provider.listen(0, '127.0.0.1', r));
  const store = new Store(':memory:');
  const notices = [];
  const app = { store, cfg: { ...DEFAULTS, baseUrl: `http://127.0.0.1:${provider.address().port}/v1`, apiKey: 'k', model: 'm' }, hub: { instructionsBlock: () => '', call: async () => '' }, retrieval: { ingest: async () => {} }, onRunIdle: () => {}, notifyPush: async (chat, result, ok) => notices.push({ id: chat.id, result, ok }) };
  const runs = createRuns(app);
  const wait = async (run) => { for (let i = 0; i < 500 && !run.done; i++) await new Promise(r => setTimeout(r, 10)); await new Promise(r => setTimeout(r, 10)); assert.ok(run.done); };
  const begin = (options = {}) => { const chat = store.chats.create({ temporary: options.temporary }); store.messages.add(chat.id, { role: 'user', content: 'hi' }); return { chat, run: runs.start({ chat, tools: [], unattended: options.unattended }) }; };
  try {
    let item = begin(); await wait(item.run); assert.deepEqual(notices.map(n => [n.result, n.ok]), [['hello', true]]);
    notices.length = 0;
    item = begin({ temporary: true }); await wait(item.run);
    item = begin({ unattended: true }); await wait(item.run);
    item = begin(); item.run.ac.abort(); await wait(item.run); assert.equal(notices.length, 0);
    item = begin(); store.chats.addQueued(item.chat.id, { id: 'q', kind: 'followup', content: 'next' }); await wait(item.run);
    await wait(runs.get(item.chat.id)); assert.equal(notices.length, 1);
    notices.length = 0; fail = true;
    item = begin(); await wait(item.run); assert.equal(notices.length, 1); assert.equal(notices[0].ok, false);
  } finally { provider.closeAllConnections(); await new Promise(r => provider.close(r)); store.close(); }
});

