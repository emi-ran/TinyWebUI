// Feedback: anyone who chats may send it, only admins read it, and it counts as unread until one opens it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tinywebui-feedback-'));
const configFile = join(dir, 'tinywebui.config.json');
writeFileSync(configFile, JSON.stringify({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', model: 'a', models: [{ id: 'a' }] }));
writeFileSync(join(dir, 'mcp.json'), '{ "mcpServers": {} }\n');
const { start } = await import('../server/server.ts');
const srv = await start({
  port: 0, host: '127.0.0.1', configFile, dbPath: join(dir, 'f.db'),
  config: { authMode: 'trusted-header', trustedProxyCidrs: ['127.0.0.1/32'], access: { bootstrapAdmins: ['sub-root'], newUsers: 'approved' } }
});
test.after(() => srv.shutdown());
const as = (id) => (path, { method = 'GET', body } = {}) => fetch(`http://127.0.0.1:${srv.address().port}${path}`, {
  method, headers: { 'content-type': 'application/json', 'x-tinysuite-user-id': id }, body: body && JSON.stringify(body)
});
const root = as('sub-root');
const user = as('sub-user');
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');

test('a person sends feedback with a screenshot and only admins see it', async () => {
  const send = (body) => user('/api/feedback', { method: 'POST', body });
  assert.equal((await send({ kind: 'praise', text: 'x' })).status, 400);
  assert.equal((await send({ kind: 'bug', text: '  ' })).status, 400);
  assert.equal((await send({ kind: 'bug', text: 'x', images: [Buffer.from('<svg/>').toString('base64')] })).status, 400);
  assert.equal((await send({ kind: 'bug', text: 'The button is gone', images: [PNG] })).status, 200);

  assert.equal((await user('/api/admin/feedback')).status, 403);
  assert.equal((await user('/api/admin/feedback/unread')).status, 403);
  const { items, unread } = await (await root('/api/admin/feedback')).json();
  assert.equal(unread, 1);
  assert.equal(items[0].text, 'The button is gone');
  assert.equal(items[0].unread, true);

  const image = `/api/admin/feedback/images/${items[0].images[0]}`;
  assert.equal((await user(image)).status, 403);
  const picture = await root(image);
  assert.equal(picture.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await picture.arrayBuffer()).toString('base64'), PNG);

  const read = await root(`/api/admin/feedback/${items[0].id}/read`, { method: 'POST', body: {} });
  assert.deepEqual(await read.json(), { unread: 0 });
  assert.equal((await root(`/api/admin/feedback/${items[0].id}`, { method: 'DELETE' })).status, 200);
  assert.equal((await root(image)).status, 404);
});
