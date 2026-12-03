import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { start } from '../server/server.ts';

test('file routes scope uploads and reads, protect raw posts and serve unsafe formats as downloads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-routes-'));
  let modelRequests = 0, modelAuthorization: string | undefined;
  const model = createServer((req, res) => {
    modelRequests++; modelAuthorization = req.headers.authorization;
    req.resume(); res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const modelAddress = model.address(); if (!modelAddress || typeof modelAddress === 'string') throw new Error('No model address');
  const srv = await start({ port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath: join(dir, 'test.db'),
    config: { authMode: 'trusted-header', trustedProxyCidrs: ['127.0.0.1/32'], access: { bootstrapAdmins: ['root'], newUsers: 'approved' },
      baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'test-main-key', documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${modelAddress.port}/v1` } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`;
  const request = (who: string, path: string, options: RequestInit = {}) => fetch(base + path, { ...options, headers: { 'x-tinysuite-user-id': who, ...options.headers } });
  try {
    const missingProject = await request('a', '/api/files?name=bad.txt&projectId=missing', { method: 'POST', body: 'must-not-save' });
    assert.equal(missingProject.status, 404);
    assert.equal(((await (await request('a', '/api/storage/usage')).json()) as { totalBytes: number }).totalBytes, 0);
    const createdProject = await request('b', '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'private' }) });
    const project = (await createdProject.json() as { project: { id: string } }).project;
    const otherProject = await request('a', `/api/files?name=bad.txt&projectId=${project.id}`, { method: 'POST', body: 'must-not-save' });
    assert.equal(otherProject.status, 404);
    assert.equal(((await (await request('a', '/api/storage/usage')).json()) as { totalBytes: number }).totalBytes, 0);
    const upload = (who: string, name: string, body: string, headers: Record<string, string> = {}) => request(who, `/api/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'text/html', ...headers }, body });
    assert.equal((await upload('a', 'x.html', '<h1>x</h1>', { origin: 'https://evil.example' })).status, 403);
    assert.equal((await upload('a', 'x.html', '<h1>x</h1>', { 'sec-fetch-site': 'cross-site' })).status, 403);
    const saved = await upload('a', 'x.html', '<h1>x</h1>', { origin: base });
    assert.equal(saved.status, 200);
    const data = await saved.json() as { file: { id: string }; existing: boolean };
    assert.equal(data.existing, false);
    const repeated = await upload('a', 'x.html', '<h1>x</h1>');
    assert.equal((await repeated.json() as { existing: boolean }).existing, true);
    const path = `/api/files/${data.file.id}`;
    assert.equal((await request('b', `${path}/content`)).status, 404);
    assert.equal((await request('b', path, { method: 'DELETE' })).status, 404);
    assert.equal((await request('b', `${path}/original`, { method: 'POST', body: 'other' })).status, 404);
    assert.equal((await request('b', '/api/files')).status, 200);
    assert.equal(((await (await request('b', '/api/files')).json()) as { files: unknown[] }).files.length, 0);
    const content = await request('a', `${path}/content`);
    assert.equal(content.headers.get('x-content-type-options'), 'nosniff');
    assert.match(content.headers.get('content-disposition')!, /^attachment;/);
    assert.equal(content.headers.get('content-type'), 'application/octet-stream');
    assert.equal(await content.text(), '<h1>x</h1>');
    const raw = await request('a', `${path}/content?raw=1`);
    assert.equal(raw.headers.get('content-type'), 'application/x-tinywebui-bytes');
    assert.equal(raw.headers.get('content-disposition'), null);
    assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await raw.text(), '<h1>x</h1>');
    assert.equal((await request('b', `${path}/content?raw=1`)).status, 404);
    const original = await request('a', `${path}/original`, { method: 'POST', body: 'original bytes' });
    assert.equal(original.status, 200);
    assert.equal((await original.json() as { file: { id: string } }).file.id, data.file.id);
    assert.equal((await request('a', '/api/files/limits')).status, 200);
    assert.equal((await request('a', '/api/storage/usage')).status, 200);
    assert.equal((await request('a', '/api/storage/test', { method: 'POST' })).status, 403);
    assert.equal((await request('a', '/api/files/test-model', { method: 'POST' })).status, 403);
    assert.equal((await request('root', '/api/storage/test', { method: 'POST' })).status, 200);
    const modelTest = await request('root', '/api/files/test-model', { method: 'POST' });
    assert.equal((await modelTest.json() as { ok: boolean }).ok, true);
    assert.equal(modelRequests, 1); assert.equal(modelAuthorization, undefined);

    const uploadToChat = async (chatId: string, name: string) => {
      const added = await request('a', `/api/chats/${chatId}/documents`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ filename: name, mime: 'text/plain', dataBase64: Buffer.from(name).toString('base64') })
      });
      assert.equal(added.status, 200);
      const saved = await request('a', `/api/files?name=${name}&chatId=${chatId}`, {
        method: 'POST', headers: { 'content-type': 'text/plain' }, body: name
      });
      assert.equal(saved.status, 200);
      return (await saved.json() as { file: { id: string } }).file.id;
    };
    const removedFile = await uploadToChat('delete-files', 'remove.txt');
    const keptFile = await uploadToChat('keep-files', 'keep.txt');
    const deleteChatPath = '/api/chats/delete-files?deleteFiles=true';
    assert.equal((await request('b', deleteChatPath, { method: 'DELETE' })).status, 404);
    assert.equal((await request('a', `/api/files/${removedFile}/content`)).status, 200);
    assert.equal((await request('a', deleteChatPath, { method: 'DELETE' })).status, 200);
    assert.equal((await request('a', '/api/chats/delete-files')).status, 404);
    assert.equal((await request('a', `/api/files/${removedFile}/content`)).status, 404);
    assert.equal((await request('a', '/api/chats/keep-files', { method: 'DELETE' })).status, 200);
    assert.equal((await request('a', `/api/files/${keptFile}/content`)).status, 200);
    assert.equal((await request('a', path, { method: 'DELETE' })).status, 200);
  } finally { await srv.shutdown(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('a missing local blob is a clean 404, and oversized uploads get a 413 the client can read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-http-'));
  const srv = await start({ port: 0, host: '127.0.0.1', configFile: false, mcpServers: {}, dbPath: join(dir, 'test.db'),
    config: { authMode: 'trusted-header', trustedProxyCidrs: ['127.0.0.1/32'], access: { bootstrapAdmins: ['root'], newUsers: 'approved' }, fileMaxMb: 1 } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`;
  const headers = { 'x-tinysuite-user-id': 'a' };
  try {
    const content = 'local body';
    const saved = await fetch(`${base}/api/files?name=${encodeURIComponent('n.txt')}`, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain', origin: base }, body: content });
    assert.equal(saved.status, 200);
    const { file } = await saved.json() as { file: { id: string } };
    const blob = join(dir, 'tinywebui-files', createHash('sha256').update(content).digest('hex'));
    rmSync(blob);
    const missing = await fetch(`${base}/api/files/${file.id}/content`, { headers });
    assert.equal(missing.status, 404);
    assert.match(String(missing.headers.get('content-type')), /application\/json/);
    assert.equal((await missing.json() as { error: string }).error, 'This file is not stored on this computer');

    const declared = await fetch(`${base}/api/files?name=big.txt`, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain', origin: base }, body: 'x'.repeat(2 * 1024 * 1024) });
    assert.equal(declared.status, 413);
    assert.match(String((await declared.json() as { error: string }).error), /upload limit/);

    const chunked = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024)); controller.close(); } });
    const streamed = await fetch(`${base}/api/files?name=stream.txt`, { method: 'POST', headers: { ...headers, 'content-type': 'text/plain', origin: base }, body: chunked, duplex: 'half' } as RequestInit);
    assert.equal(streamed.status, 413);
    assert.match(String((await streamed.json() as { error: string }).error), /upload limit/);

    assert.equal((await fetch(`${base}/api/files`, { headers })).status, 200);
  } finally { await srv.shutdown(); rmSync(dir, { recursive: true, force: true }); }
});
