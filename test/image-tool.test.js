import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { callGenerateImage, imageToolDef } from '../server/tools/image_tool.ts';

const png = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const jpeg = Buffer.from('ffd8ffe00000', 'hex');
const webp = Buffer.from('524946460400000057454250', 'hex');
const defaults = { imageModel: 'image-model', imageBaseUrl: '', imageApiKey: 'secret-for-test', imageSize: 'auto', imageQuality: 'auto', imageBackground: 'auto', imageDetail: 'high', imageFormat: 'png' };

async function withServer(handler, run) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}/v1`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}

function invoke(base, args = { prompt: 'a cat' }, overrides = {}, signal) {
  const images = [];
  return callGenerateImage(args, { config: { ...defaults, imageBaseUrl: base, ...overrides }, attachImage: image => images.push(image), signal }).then(result => ({ result, images }));
}

test('tool definition and binary response preserve request and image', async () => {
  assert.equal(imageToolDef().function.name, 'generate_image');
  await withServer(async (req, res) => {
    assert.equal(req.url, '/v1/images/generations?response_format=binary');
    assert.equal(req.headers.authorization, 'Bearer secret-for-test');
    assert.equal(req.headers.accept, 'image/*, application/json');
    let body = ''; for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), { model: 'image-model', prompt: 'a cat', n: 1, size: '1024x1024', quality: 'high', background: 'transparent', image_detail: 'high', output_format: 'png' });
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(png);
  }, async base => {
    const { result, images } = await invoke(base, { prompt: 'a cat', size: '1024x1024', quality: 'high', background: 'transparent' });
    assert.match(result, /generated/i);
    assert.deepEqual(images, [{ mime: 'image/png', data: png.toString('base64') }]);
  });
});

test('JSON base64 and JPEG/WebP magic are accepted; invalid arguments use defaults', async () => {
  for (const [bytes, mime] of [[jpeg, 'image/jpeg'], [webp, 'image/webp']]) {
    await withServer(async (req, res) => {
      let body = ''; for await (const chunk of req) body += chunk;
      const payload = JSON.parse(body);
      assert.equal(payload.size, '1536x1024'); assert.equal(payload.quality, 'low'); assert.equal(payload.background, 'opaque');
      res.end(JSON.stringify({ data: [{ b64_json: bytes.toString('base64') }] }));
    }, async base => {
      const { images } = await invoke(base, { prompt: 'test', size: 'bad', quality: 4, background: 'bad' }, { imageSize: '1536x1024', imageQuality: 'low', imageBackground: 'opaque' });
      assert.deepEqual(images, [{ mime, data: bytes.toString('base64') }]);
    });
  }
});

test('optional reference arguments sent blank or null count as unused', async () => {
  await withServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    assert.equal('image' in JSON.parse(body), false);
    res.writeHead(200, { 'content-type': 'image/png' }); res.end(png);
  }, async base => {
    for (const unused of ['', '  ', null]) {
      const { result, images } = await invoke(base, { prompt: 'a cat', reference: unused, image_url: unused });
      assert.match(result, /generated/i);
      assert.equal(images.length, 1);
    }
  });
});

test('rejects URL-only, invalid base64 and invalid magic without attaching', async () => {
  for (const body of [JSON.stringify({ data: [{ url: 'http://127.0.0.1/never-fetch' }] }), JSON.stringify({ data: [{ b64_json: '!!!!' }] }), JSON.stringify({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }), 'not json']) {
    await withServer((_req, res) => res.end(body), async base => {
      const { result, images } = await invoke(base);
      assert.match(result, /failed/i); assert.deepEqual(images, []);
    });
  }
});

test('rejects redirects and never forwards authorization to target', async () => {
  let targetCalled = false;
  await withServer((_req, res) => { targetCalled = true; res.end(png); }, async target => {
    await withServer((_req, res) => { res.writeHead(302, { location: target }); res.end(); }, async base => {
      const { result, images } = await invoke(base);
      assert.match(result, /redirect/i); assert.deepEqual(images, []); assert.equal(targetCalled, false);
    });
  });
});

test('bounds declared and streamed response sizes', async () => {
  await withServer((_req, res) => { res.writeHead(200, { 'content-length': 21 * 1024 * 1024 }); res.end(); }, async base => {
    assert.match((await invoke(base)).result, /too large/i);
  });
  await withServer((_req, res) => { res.write(Buffer.alloc(20 * 1024 * 1024)); res.end(Buffer.alloc(1)); }, async base => {
    const { result, images } = await invoke(base); assert.match(result, /too large/i); assert.deepEqual(images, []);
  });
});

test('abort stops a pending response and failures do not reveal credentials', async () => {
  await withServer((_req, res) => { res.writeHead(200); res.write('partial'); }, async base => {
    const controller = new AbortController();
    const pending = invoke(base, undefined, {}, controller.signal);
    setTimeout(() => controller.abort(), 30);
    const { result, images } = await pending;
    assert.match(result, /cancel/i); assert.deepEqual(images, []); assert.doesNotMatch(result, /secret-for-test/);
  });
  await withServer((_req, res) => { res.writeHead(500); res.end('secret-for-test'); }, async base => {
    const { result } = await invoke(base); assert.match(result, /HTTP 500/); assert.doesNotMatch(result, /secret-for-test/);
  });
});

test('validates configuration, prompt, URL and attachment availability', async () => {
  for (const [args, overrides] of [[{ prompt: '' }, {}], [{ prompt: 'x' }, { imageModel: '' }], [{ prompt: 'x' }, { imageBaseUrl: 'http://user:password@example.com' }], [{ prompt: 'x' }, { imageBaseUrl: 'file:///tmp' }]]) {
    const { result, images } = await invoke('http://127.0.0.1', args, overrides);
    assert.match(result, /failed/i); assert.deepEqual(images, []); assert.doesNotMatch(result, /password|secret-for-test/);
  }
  assert.match(await callGenerateImage({ prompt: 'x' }, { config: defaults }), /attachments are unavailable/i);
});
