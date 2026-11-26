import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { start } from '../server/server.ts';

test('chat image file lookup is scoped to chat and user, including deduplicated images', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p2-chat-image-'));
  const model = createServer((req, res) => { req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' }); res.flushHeaders(); setTimeout(() => res.end('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'), 500); });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw Error('missing address');
  const srv = await start({ port: 0, host: '127.0.0.1', dbPath: join(dir, 'db'), configFile: false, mcpServers: {}, config: {
    authMode: 'trusted-header', trustedProxyCidrs: ['127.0.0.1/32'], access: { bootstrapAdmins: ['root'], newUsers: 'approved' },
    baseUrl: `http://127.0.0.1:${address.port}/v1`, model: 'm', models: [{ id: 'm', tags: ['vision'] }], autoTitle: false
  } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw Error('missing address');
  const base = `http://127.0.0.1:${addr.port}`, bytes = Buffer.from('same image bytes');
  const req = (who: string, path: string, body?: unknown) => fetch(base + path, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-tinysuite-user-id': who }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    for (const id of ['one', 'two']) {
      const response = await req('root', '/api/chat', { chatId: id, message: 'hello', images: [{ mime: 'image/png', dataBase64: bytes.toString('base64'), filename: `${id}.png` }] });
      assert.equal(response.status, 200);
      if (id === 'one') {
        const queued = await req('root', '/api/chats/one/queue', { id: 'queue-one', kind: 'followup', message: 'queued', images: [{ mime: 'image/png', dataBase64: bytes.toString('base64') }] });
        assert.equal(queued.status, 200);
        const lookup = await req('root', '/api/chats/one/image-file', { dataBase64: bytes.toString('base64') });
        assert.equal(lookup.status, 200);
      }
      await response.text();
    }
    const data = { dataBase64: bytes.toString('base64') };
    const one = await req('root', '/api/chats/one/image-file', data), two = await req('root', '/api/chats/two/image-file', data);
    assert.equal(one.status, 200); assert.equal(two.status, 200);
    assert.equal((await one.json() as { fileId: string }).fileId, (await two.json() as { fileId: string }).fileId);
    assert.equal((await req('other', '/api/chats/one/image-file', data)).status, 404);
    assert.equal((await req('root', '/api/chats/one/image-file', { dataBase64: 'eA==' })).status, 404);
  } finally { await srv.shutdown(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); }
});
