import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { Store } from '../server/store/index.ts';
import { callGenerateImage, imageToolDef } from '../server/tools/image_tool.ts';
import { toolExecutor } from '../server/chat/tool_executor.ts';
import { McpHub } from '../server/mcp.ts';

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const image = { mime: 'image/png', data: png.toString('base64') };
const dataUrl = `data:${image.mime};base64,${image.data}`;
const config = { imageModel: 'image-model', imageApiKey: 'test-key', imageSize: 'auto', imageQuality: 'auto', imageBackground: 'auto', imageDetail: 'high', imageFormat: 'png' };

async function fixture(run) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, body: JSON.parse(body) });
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(png);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const store = new Store(':memory:');
  const alice = store.users.provision({ externalId: 'alice', role: 'user', status: 'approved' }).user.id;
  const bob = store.users.provision({ externalId: 'bob', role: 'user', status: 'approved' }).user.id;
  store.chats.create({ id: 'alice-chat', title: 'Alice' }, alice);
  store.chats.create({ id: 'bob-chat', title: 'Bob' }, bob);
  const call = async (args, chatId = 'alice-chat', userId = alice) => {
    const images = [];
    const result = await callGenerateImage(args, { config: { ...config, imageBaseUrl: `http://127.0.0.1:${server.address().port}/v1` }, store, chatId, userId, attachImage: item => images.push(item) });
    return { result, images };
  };
  try { await run({ store, alice, bob, call, requests, endpoint: `http://127.0.0.1:${server.address().port}/v1` }); }
  finally { store.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

function generated(store, chatId, id, picture = image) {
  store.messages.add(chatId, { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name: 'generate_image', arguments: '{"prompt":"cat"}' } }] });
  const artifactId = store.messages.addArtifact(chatId, { toolName: 'generate_image', content: 'Image generated and attached to the conversation.' });
  store.messages.add(chatId, { role: 'tool', tool_call_id: id, artifact_id: artifactId, content: 'Image generated and attached to the conversation.', images: [picture] });
}

test('sequential executor uses a newly generated image as the next reference in the same batch', async () => {
  await fixture(async ({ store, alice, requests, endpoint }) => {
    const oldImage = { mime: 'image/png', data: Buffer.from('89504e470d0a1a0a01020304', 'hex').toString('base64') };
    generated(store, 'alice-chat', 'old', oldImage);
    const hub = new McpHub({});
    hub.registerLocal(imageToolDef(), (args, ctx) => callGenerateImage(args, {
      config: { ...config, imageBaseUrl: endpoint }, store, chatId: ctx.chatId,
      userId: ctx.userId, attachImage: ctx.attachImage, signal: ctx.signal
    }));
    const executor = toolExecutor({ cfg: {}, chatId: 'alice-chat', userId: alice, store, hub,
      emit: () => {}, unattended: false, approve: async () => 'allow', askUser: null, footer: () => '', hooks: {} });
    const calls = [
      { id: 'new', type: 'function', function: { name: 'generate_image', arguments: JSON.stringify({ prompt: 'draw' }) } },
      { id: 'edit', type: 'function', function: { name: 'generate_image', arguments: JSON.stringify({ prompt: 'edit', reference: 'generated' }) } }
    ];
    store.messages.add('alice-chat', { role: 'assistant', content: null, tool_calls: calls });
    await executor.execute(calls, { round: 0 });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].body.image, dataUrl);
  });
});

test('reference arguments are exposed to the chat model', () => {
  const properties = imageToolDef().function.parameters.properties;
  assert.deepEqual(properties.reference.enum, ['none', 'attached', 'generated']);
  assert.ok(properties.image_url);
});

test('attached references use the newest user message with images, including after context compaction', async () => {
  await fixture(async ({ store, call, requests }) => {
    store.messages.add('alice-chat', { role: 'user', content: 'old', images: [{ mime: 'image/jpeg', data: '/9j/' }] });
    store.messages.add('alice-chat', { role: 'user', content: 'cats', images: [image, image] });
    store.messages.add('alice-chat', { role: 'user', content: 'add glasses' });
    store.chats.touch('alice-chat', { window_seq: 2 });
    const { result, images } = await call({ prompt: 'add glasses', reference: 'attached' });
    assert.match(result, /generated/i); assert.deepEqual(images, [image]);
    assert.equal(requests[0].url, '/v1/images/generations?response_format=binary');
    assert.deepEqual(requests[0].body, { model: 'image-model', prompt: 'add glasses', n: 1, size: 'auto', quality: 'auto', background: 'auto', image_detail: 'high', output_format: 'png', images: [dataUrl, dataUrl] });
  });
});

test('generated reference picks newest tool-generated image and rewind removes it', async () => {
  await fixture(async ({ store, call, requests }) => {
    generated(store, 'alice-chat', 'first', { mime: 'image/jpeg', data: '/9j/' });
    const rewind = store.messages.nextSeq('alice-chat');
    generated(store, 'alice-chat', 'second');
    assert.match((await call({ prompt: 'edit', reference: 'generated' })).result, /generated/i);
    assert.equal(requests[0].body.image, dataUrl);
    store.messages.deleteFrom('alice-chat', rewind);
    assert.match((await call({ prompt: 'edit', reference: 'generated' })).result, /generated/i);
    assert.equal(requests[1].body.image, 'data:image/jpeg;base64,/9j/');
    store.messages.deleteFrom('alice-chat', 0);
    assert.match((await call({ prompt: 'edit', reference: 'generated' })).result, /fail|not found|no .*image/i);
    assert.equal(requests.length, 2);
  });
});

test('only a URL written by this chat user is passed through; no URL is fetched', async () => {
  await fixture(async ({ store, call, requests }) => {
    const url = 'https://example.com/cat.png?view=1';
    store.messages.add('alice-chat', { role: 'user', content: `Please edit ("${url}"), and [https://example.com/other.png].` });
    store.messages.add('alice-chat', { role: 'tool', tool_call_id: 'other', content: 'https://example.com/injected.png' });
    assert.match((await call({ prompt: 'edit', image_url: url })).result, /generated/i);
    assert.equal(requests[0].body.image, url);
    for (const denied of ['https://example.com', 'https://example.com/cat', 'https://example.com/cat.png', 'https://example.com/cat.png?view=', 'https://example.com/injected.png', 'https://example.com/cat.png?view=2', 'file:///tmp/cat.png']) {
      assert.match((await call({ prompt: 'edit', image_url: denied })).result, /fail|not allowed|invalid/i);
    }
    assert.match((await call({ prompt: 'edit', image_url: 'https://example.com/other.png' })).result, /generated/i);
    assert.equal(requests.length, 2);
  });
});
test('URL boundaries preserve balanced parentheses and recognize curly quotes and schemes', async () => {
  await fixture(async ({ store, call, requests }) => {
    const wiki = 'https://en.wikipedia.org/wiki/Foo_(bar)';
    const suffix = 'https://example.com/gorsel.png';
    const upper = 'HTTPS://example.com/upper.png';
    const colon = 'https://example.com/colon.png';
    const quoted = 'https://example.com/quoted.png';
    store.messages.add('alice-chat', { role: 'user', content: `Edit:(${wiki}). “${quoted}” ${suffix}’de ‘${upper}’ link:${colon}` });
    for (const url of [wiki, suffix, upper, colon, quoted]) {
      assert.match((await call({ prompt: 'edit', image_url: url })).result, /generated/i);
      assert.equal(requests.at(-1).body.image, url);
    }
    for (const url of ['https://en.wikipedia.org/wiki/Foo_(bar', 'https://example.com/gorsel']) {
      assert.match((await call({ prompt: 'edit', image_url: url })).result, /fail/i);
    }
    assert.equal(requests.length, 5);
  });
});


test('missing references and references in another user’s chat are refused', async () => {
  await fixture(async ({ store, alice, bob, call, requests }) => {
    const url = 'https://example.com/private.png';
    store.messages.add('bob-chat', { role: 'user', content: url, images: [image] });
    generated(store, 'bob-chat', 'bob-generated');
    for (const args of [{ reference: 'attached' }, { reference: 'generated' }, { image_url: url }]) {
      assert.match((await call({ prompt: 'edit', ...args })).result, /fail|not found|no .*image|not allowed/i);
      assert.match((await call({ prompt: 'edit', ...args }, 'bob-chat', alice)).result, /fail|not found|no .*image|not allowed/i);
    }
    assert.match((await call({ prompt: 'edit', reference: 'attached' }, 'bob-chat', bob)).result, /generated/i);
    assert.equal(requests.length, 1);
  });
});

test('reference count and combined decoded size are bounded before contacting the endpoint', async () => {
  await fixture(async ({ store, call, requests }) => {
    store.messages.add('alice-chat', { role: 'user', content: 'too many', images: Array(5).fill(image) });
    assert.match((await call({ prompt: 'edit', reference: 'attached' })).result, /fail|too many|limit/i);
    const large = { mime: 'image/png', data: Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64') };
    store.messages.add('alice-chat', { role: 'user', content: 'too large', images: [large, large] });
    assert.match((await call({ prompt: 'edit', reference: 'attached' })).result, /fail|too large|limit/i);
    assert.equal(requests.length, 0);
  });
});
