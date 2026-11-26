import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Store } from '../server/store/index.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { createLibrary } from '../server/files/library.ts';
import { signV4 } from '../server/files/r2.ts';

const meta = { projectId: null, name: 'a.txt', mime: 'text/plain', kind: 'text' as const, source: 'upload' as const };
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const bytes = async (stream: Readable) => { const parts: Buffer[] = []; for await (const p of stream) parts.push(Buffer.from(p)); return Buffer.concat(parts).toString(); };

test('AWS published IAM SigV4 example', () => {
  const signed = signV4('GET', new URL('https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08'), sha(''),
    { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    new Date('2015-08-30T12:36:00Z'), 'us-east-1', 'iam', { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' });
  assert.match(signed.authorization, /Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/);
});

test('local streams enforce limits and quota, deduplicate, clean aborted uploads and sweep', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-test-')), store = new Store(':memory:');
  const cfg = { ...DEFAULTS, fileMaxMb: 0.00001, storageQuotaMb: 0.00002 };
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => cfg });
  try {
    const first = await library.save(Readable.from(['abc', 'def']), meta, null);
    assert.equal(first.existing, false);
    assert.equal(await bytes(await library.open(first.hash)), 'abcdef');
    const same = await library.save(Readable.from(['abcdef']), { ...meta, name: 'other' }, null);
    assert.equal(same.existing, true); assert.equal(same.id, first.id);
    await assert.rejects(library.save(Readable.from(['01234567890']), meta, null), /upload limit/);
    async function* broken() { yield 'abc'; throw new Error('disconnected'); }
    await assert.rejects(library.save(Readable.from(broken()), meta, null), /disconnected/);
    assert.deepEqual(readdirSync(library.directory()), [first.hash]);
    cfg.storageQuotaMb = 0.000006;
    await assert.rejects(library.save(Readable.from(['different']), meta, null), /quota/);
    assert.equal((await library.usage(null)).totalBytes, 6);
    await library.remove(first.id, null);
    assert.deepEqual(readdirSync(library.directory()), []);
    assert.equal(store.files.blobBytes(), 0);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('simultaneous sweep and upload retain the content and owner references are checked', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-race-')), store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => DEFAULTS });
  try {
    store.db.prepare("INSERT INTO users(id,created_at) VALUES('a',1),('b',1)").run();
    const project = store.projects.create('private', 'a')!, chat = store.chats.create({}, 'a')!;
    await assert.rejects(library.save(Readable.from(['x']), { ...meta, projectId: project.id }, 'b'), /Project not found/);
    await assert.rejects(library.save(Readable.from(['x']), { ...meta, chatId: chat.id }, 'b'), /Chat not found/);
    const old = await library.save(Readable.from(['content']), meta, 'a');
    assert.equal(store.files.remove(old.id, 'a'), true);
    const [, replacement] = await Promise.all([library.sweep(), library.save(Readable.from(['content']), meta, 'b')]);
    assert.equal(await bytes(await library.open(replacement.hash)), 'content');
    assert.equal(store.files.get(replacement.id, 'a'), null);
    assert.ok(store.files.get(replacement.id, 'b'));
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('mock R2 verifies SigV4, streams round trips and refuses a changed location', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-r2-')), store = new Store(':memory:');
  const access = 'test-access', secret = 'test-secret';
  const objects = new Map<string, Buffer>();
  let rejectNextPut = false;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks), stamp = String(req.headers['x-amz-date']), day = stamp.slice(0, 8);
    const payload = String(req.headers['x-amz-content-sha256']);
    const canonical = `${req.method}\n${req.url}\n\nhost:${req.headers.host}\nx-amz-content-sha256:${payload}\nx-amz-date:${stamp}\n\nhost;x-amz-content-sha256;x-amz-date\n${payload}`;
    const mac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
    const key = mac(mac(mac(mac(`AWS4${secret}`, day), 'auto'), 's3'), 'aws4_request');
    const signature = createHmac('sha256', key).update(`AWS4-HMAC-SHA256\n${stamp}\n${day}/auto/s3/aws4_request\n${sha(canonical)}`).digest('hex');
    if (!String(req.headers.authorization).includes(`Credential=${access}/`) || !String(req.headers.authorization).endsWith(`Signature=${signature}`) || (req.method === 'PUT' && sha(body) !== payload)) { res.writeHead(403); res.end(); return; }
    const name = String(req.url);
    if (req.method === 'PUT' && rejectNextPut) { rejectNextPut = false; res.writeHead(403); res.end(); }
    else if (req.method === 'PUT') { objects.set(name, body); res.end(); }
    else if (req.method === 'GET' && objects.has(name)) res.end(objects.get(name));
    else if (req.method === 'DELETE') { objects.delete(name); res.end(); }
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No address');
  const cfg = { ...DEFAULTS, r2Endpoint: `http://127.0.0.1:${address.port}`, r2Bucket: 'bucket', r2AccessKeyId: access, r2SecretAccessKey: secret, r2ThresholdMb: 0 };
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => cfg });
  try {
    assert.equal((await library.testR2()).ok, true);
    rejectNextPut = true;
    await assert.rejects(library.save(Readable.from(['rejected']), meta, null), /credentials or bucket access/);
    assert.equal(store.files.blobBytes(), 0);
    assert.equal(store.files.list(null, null).length, 0);
    assert.deepEqual(readdirSync(library.directory()), []);
    const file = await library.save(Readable.from(['remote body']), meta, null);
    assert.equal(file.storage, 'r2'); assert.equal(await bytes(await library.open(file.hash)), 'remote body');
    cfg.r2Bucket = 'other';
    await assert.rejects(library.open(file.hash), /original endpoint and bucket/);
    await library.remove(file.id, null);                   // the change succeeds; its blob waits for the original location
    assert.equal(store.files.get(file.id, null), null);
    assert.equal(objects.size, 1);
    cfg.r2Bucket = 'bucket'; await library.sweep();
    assert.equal(objects.size, 0); assert.deepEqual(readdirSync(library.directory()), []);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

/** A mock bucket: `failDelete` answers the next DELETE of a key with that status instead of deleting it. */
async function mockBucket() {
  const objects = new Map<string, Buffer>(), failDelete = new Map<string, number>();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const key = decodeURIComponent(String(req.url)).split('/').slice(2).join('/');
    if (req.method === 'PUT') { objects.set(key, Buffer.concat(chunks)); res.end(); return; }
    if (req.method === 'GET') { if (objects.has(key)) res.end(objects.get(key)); else { res.writeHead(404); res.end(); } return; }
    if (req.method === 'DELETE') {
      const status = failDelete.get(key); failDelete.delete(key);
      if (status === 404) objects.delete(key);
      if (status && status !== 404) { res.writeHead(status); res.end('failed'); return; }
      objects.delete(key); res.writeHead(204); res.end(); return;
    }
    res.writeHead(405); res.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('No address');
  return { url: `http://127.0.0.1:${address.port}`, objects, failDelete, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}

test('a cleanup failure after a change does not fail the change, and sweeps resume later', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-tidy-')), store = new Store(':memory:');
  const bucket = await mockBucket();
  const cfg = { ...DEFAULTS, r2Endpoint: bucket.url, r2Bucket: 'bucket', r2AccessKeyId: 'a', r2SecretAccessKey: 's', r2ThresholdMb: 0 };
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => cfg });
  try {
    const file = await library.save(Readable.from(['remote body']), meta, null);
    cfg.r2Endpoint = '';                                   // R2 unset after the upload
    await library.remove(file.id, null);                    // must succeed: the row is already gone
    assert.equal(store.files.get(file.id, null), null);
    assert.equal(store.files.blobBytes(), file.size);      // blob kept for a later sweep
    assert.equal(bucket.objects.size, 1);
    cfg.r2Endpoint = bucket.url;
    await library.sweep();
    assert.equal(bucket.objects.size, 0); assert.equal(store.files.blobBytes(), 0);
    assert.deepEqual(readdirSync(library.directory()), []);
  } finally { await bucket.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a remote 404 on delete counts as removed, and one failing blob does not stop the others', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-sweep-')), store = new Store(':memory:');
  const bucket = await mockBucket();
  const cfg = { ...DEFAULTS, r2Endpoint: bucket.url, r2Bucket: 'bucket', r2AccessKeyId: 'a', r2SecretAccessKey: 's', r2ThresholdMb: 0 };
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => cfg });
  try {
    const gone = await library.save(Readable.from(['gone remotely']), { ...meta, name: 'gone' }, null);
    const broken = await library.save(Readable.from(['remote refuses']), { ...meta, name: 'broken' }, null);
    cfg.r2ThresholdMb = 1000;
    const local = await library.save(Readable.from(['local body']), { ...meta, name: 'local' }, null);
    for (const file of [gone, broken, local]) store.files.remove(file.id, null);
    bucket.failDelete.set(gone.hash, 404); bucket.failDelete.set(broken.hash, 500);
    await library.sweep();                                  // must resolve
    assert.equal(store.files.blob(gone.hash), null);        // 404 is success
    assert.equal(store.files.blob(local.hash), null);       // a later blob is still cleaned
    assert.ok(store.files.blob(broken.hash));               // non-404 keeps the row
    assert.equal(bucket.objects.has(broken.hash), true);
    assert.equal(readdirSync(library.directory()).includes(broken.hash + '.r2'), true);
    await library.sweep();                                  // retry succeeds
    assert.equal(store.files.blobBytes(), 0); assert.equal(bucket.objects.size, 0);
    assert.deepEqual(readdirSync(library.directory()), []);
  } finally { await bucket.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('a stale marker left by a crash does not block an upload of the same content', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tiny-files-marker-')), store = new Store(':memory:');
  const bucket = await mockBucket();
  const cfg = { ...DEFAULTS, r2Endpoint: bucket.url, r2Bucket: 'bucket', r2AccessKeyId: 'a', r2SecretAccessKey: 's', r2ThresholdMb: 0 };
  const library = createLibrary({ store, dbPath: join(dir, 'database'), config: () => cfg });
  try {
    const content = 'after a crash';
    mkdirSync(library.directory(), { recursive: true });
    writeFileSync(join(library.directory(), `${sha(content)}.r2`), 'https://old.example/bucket');
    const file = await library.save(Readable.from([content]), meta, null);
    assert.equal(file.storage, 'r2');
    assert.equal(await bytes(await library.open(file.hash)), content);
  } finally { await bucket.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});
