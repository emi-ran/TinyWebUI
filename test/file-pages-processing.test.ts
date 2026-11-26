import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { start } from '../server/server.ts';
import { Store } from '../server/store/index.ts';
import { createLibrary } from '../server/files/library.ts';
import { createFileProcessing } from '../server/files/processing.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { Readable } from 'node:stream';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const waitFor = async (fn: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error('Timed out waiting for document processing');
};

test('page upload resumes, respects choices, pauses and resumes without forwarding another host key', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-pages-'));
  let requests = 0, authorization: string | undefined, hold = false;
  const model = createServer(async (req, res) => {
    requests++; authorization = req.headers.authorization;
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    if (hold) return;
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: { type: string; text?: string }[] }[] };
    const content = body.messages.at(-1)?.content ?? [];
    const numbers = content.flatMap(p => /^Page (\d+):$/.exec(p.text ?? '')?.[1] ?? []);
    const answer = numbers.length > 1 ? JSON.stringify(Object.fromEntries(numbers.map(n => [n, `text ${n}`]))) : 'page text';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }], usage: { prompt_tokens: 12, completion_tokens: 4 } })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  const options = { port: 0, host: '127.0.0.1', configFile: false as const, mcpServers: {}, dbPath: join(dir, 'test.db'),
    config: { authMode: 'local' as const, baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'test-main-key', documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${address.port}/v1`, pdfAutoReadPages: 1 } };
  const srv = await start(options);
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`;
  const request = (path: string, options: RequestInit = {}) => fetch(base + path, options);
  const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const upload = await request('/api/files?name=scan.pdf', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'pdf' });
    const { file } = await upload.json() as { file: { id: string } }; const path = `/api/files/${file.id}`;
    for (const page of [1, 2]) {
      assert.equal((await request(`${path}/pages/${page}`, json('PUT', { text: '', needsImage: true }))).status, 200);
      assert.equal((await request(`${path}/pages/${page}/image`, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: png })).status, 200);
    }
    const status = async () => (await (await request(`${path}/pages`)).json()) as { file: { status: string; readMode: string | null }; pages: { status: string; hasImage: boolean }[] };
    assert.equal((await status()).pages.filter(p => p.hasImage).length, 2);
    assert.equal((await request(`${path}/pages/done`, json('POST', { pageCount: 2 }))).status, 200);
    assert.equal((await status()).file.status, 'awaiting_choice'); assert.equal(requests, 0);
    assert.equal((await request(`${path}/pages/done`, json('POST', { pageCount: 2 }))).status, 200);
    const autoUpload = await request('/api/files?name=auto.pdf', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'auto-pdf' });
    const auto = (await autoUpload.json() as { file: { id: string } }).file.id, autoPath = `/api/files/${auto}`;
    await request(`${autoPath}/pages/1`, json('PUT', { text: '', needsImage: true }));
    await request(`${autoPath}/pages/1/image`, { method: 'PUT', body: png });
    await request(`${autoPath}/pages/done`, json('POST', { pageCount: 1 }));
    await waitFor(async () => ((await (await request(`${autoPath}/pages`)).json()) as { file: { status: string } }).file.status === 'ready');
    assert.equal(requests, 1);
    hold = true;
    assert.equal((await request(`${path}/read`, json('POST', { mode: 'all' }))).status, 200);
    await waitFor(() => requests === 2);
    assert.equal((await request(`${path}/read`, json('POST', { mode: 'paused' }))).status, 200);
    assert.equal((await status()).file.readMode, 'paused');
    hold = false;
    assert.equal((await request(`${path}/read`, json('POST', { mode: 'all' }))).status, 200);
    await waitFor(async () => (await status()).file.status === 'ready');
    assert.deepEqual((await status()).pages.map(p => p.status), ['read', 'read']);
    assert.equal(authorization, undefined);
    assert.equal((await request(`${path}/read-estimate`).then(r => r.json()) as { rough: boolean }).rough, true);
    const mapUpload = await request('/api/files?name=map.pdf', { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: 'map-pdf' });
    const map = (await mapUpload.json() as { file: { id: string } }).file.id, mapPath = `/api/files/${map}`;
    await request(`${mapPath}/pages/1`, json('PUT', { text: 'Contents', needsImage: false }));
    await request(`${mapPath}/pages/done`, json('POST', { pageCount: 1 }));
    const beforeMap = requests; hold = true;
    const mapResponse = await request(`${mapPath}/read`, { ...json('POST', { mode: 'on_demand' }), signal: AbortSignal.timeout(1000) });
    assert.equal(mapResponse.status, 200);
    await waitFor(() => requests === beforeMap + 1);
    assert.equal((await request(`${mapPath}/read`, json('POST', { mode: 'paused' }))).status, 200);
    assert.equal(((await (await request(`${mapPath}/pages`)).json()) as { file: { readMode: string } }).file.readMode, 'paused');
  } finally { await srv.shutdown(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('an unfinished all-pages job resumes after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-page-restart-')); let requests = 0, hold = true;
  const model = createServer(async (req, res) => {
    requests++; req.resume();
    if (hold) return;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"after restart"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  const cfg = { ...DEFAULTS, documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${address.port}/v1` }, db = join(dir, 'db');
  let store = new Store(db), library = createLibrary({ store, dbPath: db, config: () => cfg });
  let processing = createFileProcessing({ store, library, config: () => cfg });
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'scan.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    store.files.upsertPage(file.id, { page: 1, status: 'needs_read' }, null);
    await library.savePageImage(Readable.from([png]), file.id, 1, null);
    store.files.set(file.id, { page_count: 1, status: 'processing', read_mode: 'all' }, null);
    processing.start(file.id, null); await waitFor(() => requests === 1);
    await processing.close(); store.close();
    hold = false; store = new Store(db); library = createLibrary({ store, dbPath: db, config: () => cfg });
    processing = createFileProcessing({ store, library, config: () => cfg }); processing.resume();
    await waitFor(() => store.files.get(file.id, null)?.status === 'ready');
    assert.equal(store.files.getPage(file.id, 1, null)?.text, 'after restart');
    assert.equal(store.files.reads(null).length, 2);
  } finally { await processing.close(); store.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('text is immediately ready and a blank document model never starts reading', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-page-no-model-'));
  const srv = await start({ port: 0, configFile: false, mcpServers: {}, dbPath: join(dir, 'db'), config: { authMode: 'local', documentModel: '' } });
  const addr = srv.address(); if (!addr || typeof addr === 'string') throw new Error('No server address');
  const base = `http://127.0.0.1:${addr.port}`, json = (body: unknown) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const upload = async (name: string, body: string) => (await (await fetch(`${base}/api/files?name=${name}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body })).json()) as { file: { id: string } };
    const text = (await upload('text.pdf', 'text-pdf')).file.id, scan = (await upload('scan.pdf', 'scan-pdf')).file.id;
    const page = (id: string, data: unknown) => fetch(`${base}/api/files/${id}/pages/1`, { ...json(data), method: 'PUT' });
    await page(text, { text: 'searchable layer', needsImage: false });
    const ready = await (await fetch(`${base}/api/files/${text}/pages/done`, json({ pageCount: 1 }))).json() as { file: { status: string } };
    assert.equal(ready.file.status, 'ready');
    assert.equal((await page(text, { text: '', needsImage: true })).status, 409);
    assert.equal((await fetch(`${base}/api/files/${text}/pages/1/image`, { method: 'PUT', body: png })).status, 409);
    assert.equal((await fetch(`${base}/api/files/${text}/read`, json({ mode: 'all' }))).status, 200);
    assert.equal((await fetch(`${base}/api/files/${text}/read`, json({ mode: 'on_demand' }))).status, 200);
    await page(scan, { text: '', needsImage: true });
    await fetch(`${base}/api/files/${scan}/pages/1/image`, { method: 'PUT', body: png });
    const waiting = await (await fetch(`${base}/api/files/${scan}/pages/done`, json({ pageCount: 1 }))).json() as { file: { status: string; error: string } };
    assert.equal(waiting.file.status, 'partial'); assert.match(waiting.file.error, /not configured/);
    assert.equal((await fetch(`${base}/api/files/${scan}/read`, json({ mode: 'all' }))).status, 409);
  } finally { await srv.shutdown(); rmSync(dir, { recursive: true, force: true }); }
});

test('a failed page gets bounded retries and does not stop later pages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-page-failure-')), store = new Store(':memory:');
  const calls: string[] = [];
  const model = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as { messages: { content: { text?: string }[] }[] };
    const numbers = (body.messages.at(-1)?.content ?? []).flatMap(p => /^Page (\d+):$/.exec(p.text ?? '')?.[1] ?? []);
    calls.push(numbers.join(','));
    if (numbers.length === 1 && numbers[0] === '2') { res.writeHead(500); res.end(); return; }
    const answer = numbers.length > 1 ? 'not-json' : `text ${numbers[0]}`;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No model address');
  const cfg = { ...DEFAULTS, documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${address.port}/v1` };
  const library = createLibrary({ store, dbPath: join(dir, 'db'), config: () => cfg });
  const processing = createFileProcessing({ store, library, config: () => cfg });
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'f.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    for (const page of [1, 2, 3]) {
      store.files.upsertPage(file.id, { page, status: 'needs_read' }, null);
      await library.savePageImage(Readable.from([png]), file.id, page, null);
    }
    store.files.set(file.id, { page_count: 3, status: 'processing', read_mode: 'all' }, null);
    processing.start(file.id, null); await waitFor(() => store.files.get(file.id, null)?.status === 'partial');
    assert.deepEqual(store.files.pageStatuses(file.id, null).map(p => p.status), ['read', 'failed', 'read']);
    assert.equal(calls.filter(c => c === '2').length, 2);
    assert.equal(store.files.reads(null).length, calls.length);
  } finally { await processing.close(); store.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});

test('on-demand background outline pauses, resumes after restart and stops when deleted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-outline-job-')), db = join(dir, 'db');
  let calls = 0, hold = true;
  const model = createServer((req, res) => {
    calls++; req.resume(); if (hold) return;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"Contents: section 1"}}]}\n\ndata: [DONE]\n\n');
  });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const cfg = { ...DEFAULTS, documentModel: 'reader', documentModelBaseUrl: `http://127.0.0.1:${address.port}/v1` };
  let store = new Store(db), library = createLibrary({ store, dbPath: db, config: () => cfg });
  let processing = createFileProcessing({ store, library, config: () => cfg });
  try {
    const file = await library.save(Readable.from(['pdf']), { projectId: null, name: 'outline.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    store.files.upsertPage(file.id, { page: 1, status: 'text', text: 'Section 1', text_source: 'layer' }, null);
    store.files.set(file.id, { page_count: 1, read_mode: 'on_demand', status: 'processing' }, null);
    processing.start(file.id, null); await waitFor(() => calls === 1); await processing.stop(file.id);
    store.files.set(file.id, { read_mode: 'paused', status: 'partial' }, null);
    assert.equal(store.files.get(file.id, null)?.outline_json, null);
    store.files.set(file.id, { read_mode: 'on_demand', status: 'processing' }, null);
    await processing.close(); store.close();
    store = new Store(db); library = createLibrary({ store, dbPath: db, config: () => cfg });
    processing = createFileProcessing({ store, library, config: () => cfg }); hold = false; processing.resume();
    await waitFor(() => !!store.files.get(file.id, null)?.outline_json);
    assert.match(store.files.get(file.id, null)?.outline_json ?? '', /section 1/);
    assert.equal(store.files.reads(null).length, 2);
    const next = await library.save(Readable.from(['other']), { projectId: null, name: 'delete.pdf', mime: 'application/pdf', kind: 'pdf', source: 'upload' }, null);
    store.files.upsertPage(next.id, { page: 1, status: 'text', text: 'Contents', text_source: 'layer' }, null);
    store.files.set(next.id, { page_count: 1, read_mode: 'on_demand', status: 'processing' }, null);
    hold = true; processing.start(next.id, null); await waitFor(() => calls === 3);
    await processing.stop(next.id); await library.remove(next.id, null);
    assert.equal(store.files.get(next.id, null), null); assert.equal(calls, 3);
  } finally { await processing.close(); store.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); rmSync(dir, { recursive: true, force: true }); }
});
