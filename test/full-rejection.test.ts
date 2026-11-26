import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, scryptSync } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { writeFullArchive } from '../server/transfer/full_archive.ts';
import { pendingFullRestore, queueFullRestore } from '../server/transfer/full_pending.ts';

function traversalArchive(zip: Buffer): Buffer {
  const out = Buffer.from(zip), manifestSize = out.readUInt32LE(18), manifest = out.subarray(43, 43 + manifestSize);
  const header = 43 + manifestSize, start = header + 30 + 'payload.bin'.length, size = out.readUInt32LE(header + 18);
  const settings = JSON.parse(manifest.toString()), key = scryptSync('password 123', Buffer.from(settings.kdf.salt, 'hex'), 32,
    { N: settings.kdf.N, r: settings.kdf.r, p: settings.kdf.p, maxmem: 160 * 1024 * 1024 });
  const nonce = out.subarray(start, start + 12), decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(manifest); decipher.setAuthTag(out.subarray(start + size - 16, start + size));
  const plain = Buffer.concat([decipher.update(out.subarray(start + 12, start + size - 16)), decipher.final()]);
  const record = plain.indexOf(Buffer.from('"name":"database"'));
  assert.ok(record >= 0);
  Buffer.from('"name":"../evil!"').copy(plain, record);
  const cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(manifest);
  Buffer.concat([cipher.update(plain), cipher.final()]).copy(out, start + 12);
  cipher.getAuthTag().copy(out, start + size - 16); key.fill(0);
  const checksum = crc32(out.subarray(start, start + size)), central = out.readUInt32LE(out.length - 6);
  out.writeUInt32LE(checksum, header + 14);
  out.writeUInt32LE(checksum, central + 46 + 'manifest.json'.length + 16);
  return out;
}

test('invalid restores leave the target and pending area untouched', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-reject-'));
  try {
    const target = join(root, 'target'); await mkdir(target);
    const targets = { dataDir: target, database: join(target, 'db'), config: join(target, 'config'),
      secrets: join(target, 'secrets'), mcp: join(target, 'mcp.json'),
      files: join(target, 'files'), mcpData: join(target, 'mcp') };
    await writeFile(targets.database, 'untouched database');
    await writeFile(targets.config, '{"authMode":"local"}');
    await writeFile(targets.secrets, '{"key":"untouched"}');
    const source = new Store(join(root, 'source')); const snapshot = join(root, 'snapshot');
    source.snapshot(snapshot); source.close();
    const good = join(root, 'good.zip');
    await writeFullArchive(good, 'password 123', [{ name: 'database', path: snapshot }], { schema: SCHEMA_VERSION, app: 'test' });
    const bytes = await readFile(good), damaged = Buffer.from(bytes);
    damaged[Math.floor(damaged.length / 2)] ^= 1;
    const corrupt = join(root, 'corrupt.zip'), truncated = join(root, 'truncated.zip'), traversal = join(root, 'traversal.zip');
    await writeFile(corrupt, damaged); await writeFile(truncated, bytes.subarray(0, -1)); await writeFile(traversal, traversalArchive(bytes));
    const newer = join(root, 'newer.zip');
    await writeFullArchive(newer, 'password 123', [{ name: 'database', path: snapshot }], { schema: SCHEMA_VERSION + 1, app: 'test' });
    for (const [zip, password] of [[good, 'wrong password'], [corrupt, 'password 123'], [truncated, 'password 123'],
      [traversal, 'password 123'], [newer, 'password 123']] as const) {
      await assert.rejects(queueFullRestore(zip, password, targets));
      assert.equal(await readFile(targets.database, 'utf8'), 'untouched database');
      assert.equal(await readFile(targets.config, 'utf8'), '{"authMode":"local"}');
      assert.equal(await readFile(targets.secrets, 'utf8'), '{"key":"untouched"}');
      assert.equal(pendingFullRestore(targets), null);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
