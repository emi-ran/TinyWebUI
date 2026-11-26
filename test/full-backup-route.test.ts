import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { start } from '../server/server.ts';
import { stageFullBackup } from '../server/transfer/full_stage.ts';
import { trustedServer } from './trusted-helpers.js';
import { backupError, receiveFullBackup } from '../server/routes/transfer.ts';

test('restore upload accepts fragmented password headers and streams all archive bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-upload-parts-'));
  try {
    const password = Buffer.from('password 123'), length = Buffer.alloc(4);
    length.writeUInt32BE(password.length);
    const payload = Buffer.alloc(1024 * 1024, 0x5a);
    const input = Buffer.concat([length, password, payload]);
    async function* chunks() {
      for (let i = 0; i < length.length + password.length; i++) yield input.subarray(i, i + 1);
      for (let i = length.length + password.length; i < input.length; i += 8192) yield input.subarray(i, i + 8192);
    }
    const req = Object.assign(Readable.from(chunks()), { headers: {} }) as unknown as IncomingMessage;
    const path = join(dir, 'upload.zip');
    assert.equal(await receiveFullBackup(req, path), 'password 123');
    assert.deepEqual(await readFile(path), payload);
    const invalid = Object.assign(Readable.from([Buffer.from([0, 0, 0, 7])]), { headers: {} }) as unknown as IncomingMessage;
    await assert.rejects(receiveFullBackup(invalid, join(dir, 'invalid.zip')), /password length/i);
    const oversized = Object.assign(Readable.from([]), { headers: { 'content-length': String(0xffffffff + 4101) } }) as unknown as IncomingMessage;
    await assert.rejects(receiveFullBackup(oversized, join(dir, 'oversized.zip')), /4 GiB/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('backup errors describe safe actionable causes without exposing file paths', () => {
  const noSpace = Object.assign(new Error('ENOSPC /private/secret'), { code: 'ENOSPC' });
  assert.match(backupError(noSpace, true).message, /disk space/);
  assert.equal(backupError(noSpace, true).status, 507);
  assert.match(backupError(new Error('Backup database is newer than this TinyWebUI'), true).message, /newer/);
  assert.match(backupError(new Error('Backup exceeds the ZIP size limit of 4 GiB'), true).message, /4 GiB/);
  assert.match(backupError(new Error('Backup configuration would prevent TinyWebUI from starting'), true).message, /configuration/);
  assert.match(backupError(new Error('Library blob does not match its database'), false).message, /library file/i);
  assert.match(backupError(new Error('R2 location marker is invalid'), false).message, /R2 location marker/);
  assert.doesNotMatch(backupError(noSpace, false).message, /private|secret/);
  assert.match(backupError(new Error('decrypt error'), true).message, /password or damaged/);
});

test('full backup download is restricted to admins even if a role has settings', async () => {
  const t = await trustedServer({ access: { roles: { user: { features: ['chat', 'settings'], models: '*' } } } });
  try {
    const response = await t.as({ id: 'ordinary' })('/api/full-backup', { method: 'POST', body: { password: 'password 123' } });
    assert.equal(response.status, 403);
    const restore = await t.as({ id: 'ordinary' })('/api/full-restore', { method: 'POST', body: { password: 'password 123' } });
    assert.equal(restore.status, 403);
  } finally { await t.srv.shutdown(); await rm(t.dir, { recursive: true, force: true }); }
});

test('local admin downloads a decryptable ZIP', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-full-route-'));
  const configFile = join(dir, 'config.json');
  await writeFile(configFile, '{}');
  await writeFile(join(dir, 'mcp.json'), '{"mcpServers":{}}');
  const options = { port: 0, configFile, dbPath: join(dir, 'db'), watch: false, config: { authMode: 'local' as const } };
  let srv = await start(options);
  try {
    const address = srv.address();
    if (!address || typeof address === 'string') throw new Error('server has no TCP address');
    const base = 'http://127.0.0.1:' + address.port;
    const short = await fetch(base + '/api/full-backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'short' }) });
    assert.equal(short.status, 400);
    const response = await fetch(base + '/api/full-backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'password 123' }) });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    const zip = join(dir, 'download.zip');
    await writeFile(zip, Buffer.from(await response.arrayBuffer()));
    const stage = join(dir, 'stage');
    await stageFullBackup(zip, 'password 123', stage);
    assert.equal(await readFile(join(stage, 'config'), 'utf8'), '{}');
    const pass = Buffer.from('password 123'), size = Buffer.alloc(4);
    size.writeUInt32BE(pass.length);
    const upload = await fetch(base + '/api/full-restore', { method: 'POST',
      headers: { 'content-type': 'application/octet-stream' }, body: Buffer.concat([size, pass, await readFile(zip)]) });
    assert.equal(upload.status, 200);
    const pending = await fetch(base + '/api/full-restore').then(res => res.json());
    assert.equal(pending.pending.phase, 'ready');
    const cancelled = await fetch(base + '/api/full-restore', { method: 'DELETE' }).then(res => res.json());
    assert.equal(cancelled.cancelled, true);
    const secondUpload = await fetch(base + '/api/full-restore', { method: 'POST',
      headers: { 'content-type': 'application/octet-stream' }, body: Buffer.concat([size, pass, await readFile(zip)]) });
    assert.equal(secondUpload.status, 200);
    await assert.rejects(start(options), /in use/);
    await srv.shutdown();
    srv = await start(options);
    const nextAddress = srv.address();
    if (!nextAddress || typeof nextAddress === 'string') throw new Error('server has no TCP address');
    const after = await fetch('http://127.0.0.1:' + nextAddress.port + '/api/full-restore').then(res => res.json());
    assert.equal(after.pending, null);
  } finally { await srv.shutdown(); await rm(dir, { recursive: true, force: true }); }
});
