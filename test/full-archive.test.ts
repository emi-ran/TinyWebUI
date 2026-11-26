import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, createHash, scryptSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFullArchive, writeFullArchive } from '../server/transfer/full_archive.ts';

function payloadLayout(zip: Buffer) {
  const manifestSize = zip.readUInt32LE(18), manifestStart = 43, manifest = zip.subarray(manifestStart, manifestStart + manifestSize);
  const header = manifestStart + manifestSize, data = header + 30 + 'payload.bin'.length;
  const size = zip.readUInt32LE(header + 18), central = zip.readUInt32LE(zip.length - 6);
  return { manifest, header, data, size, centralPayload: central + 46 + 'manifest.json'.length };
}
function updatePayloadCrc(zip: Buffer): void {
  const { header, data, size, centralPayload } = payloadLayout(zip);
  let crc = 0xffffffff;
  for (const byte of zip.subarray(data, data + size)) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  crc = (crc ^ 0xffffffff) >>> 0;
  zip.writeUInt32LE(crc, header + 14); zip.writeUInt32LE(crc, centralPayload + 16);
}
function withTraversal(zip: Buffer, password: string): Buffer {
  const result = Buffer.from(zip), { manifest, data, size } = payloadLayout(result);
  const m = JSON.parse(manifest.toString()), key = scryptSync(password, Buffer.from(m.kdf.salt, 'hex'), 32,
    { N: m.kdf.N, r: m.kdf.r, p: m.kdf.p, maxmem: 160 * 1024 * 1024 });
  const nonce = result.subarray(data, data + 12), tag = result.subarray(data + size - 16, data + size);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAAD(manifest); decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(result.subarray(data + 12, data + size - 16)), decipher.final()]);
  const at = plain.indexOf(Buffer.from('"name":"database"'));
  assert.ok(at >= 0);
  Buffer.from('"name":"../evil!"').copy(plain, at);
  const cipher = createCipheriv('aes-256-gcm', key, nonce); cipher.setAAD(manifest);
  Buffer.concat([cipher.update(plain), cipher.final()]).copy(result, data + 12);
  cipher.getAuthTag().copy(result, data + size - 16);
  key.fill(0); updatePayloadCrc(result);
  return result;
}

test('encrypted ZIP authenticates its contents before extracting them', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-full-archive-'));
  try {
    const db = join(dir, 'db'), blob = join(dir, 'blob'), zip = join(dir, 'backup.zip');
    const bytes = Buffer.from('private space file bytes');
    const name = 'files/' + createHash('sha256').update(bytes).digest('hex');
    await writeFile(db, 'private database'); await writeFile(blob, bytes);
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: db }, { name, path: blob }], { schema: 22, app: 'test' });
    const archive = await readFile(zip);
    assert.equal(archive.readUInt32LE(0), 0x04034b50);
    assert.equal(archive.includes(Buffer.from('private database')), false);
    assert.equal(archive.includes(Buffer.from(name)), false);
    const stage = join(dir, 'stage');
    const manifest = await readFullArchive(zip, 'password 123', stage);
    assert.equal(manifest.schema, 22);
    assert.deepEqual(await readFile(join(stage, name)), bytes);
    assert.equal(await readFile(join(stage, 'database'), 'utf8'), 'private database');
    const wrong = join(dir, 'wrong');
    await assert.rejects(readFullArchive(zip, 'wrong password', wrong));
    await assert.rejects(access(wrong));
    const broken = Buffer.from(archive); broken[Math.floor(broken.length / 2)] ^= 1;
    const badZip = join(dir, 'bad.zip'); await writeFile(badZip, broken);
    const badStage = join(dir, 'bad-stage');
    await assert.rejects(readFullArchive(badZip, 'password 123', badStage));
    await assert.rejects(access(badStage));
    const shortZip = join(dir, 'short.zip'); await writeFile(shortZip, archive.subarray(0, -1));
    await assert.rejects(readFullArchive(shortZip, 'password 123', join(dir, 'short-stage')));
    const forged = Buffer.from(archive), layout = payloadLayout(forged);
    forged[layout.data + 20] ^= 1; updatePayloadCrc(forged);
    const forgedZip = join(dir, 'forged.zip'); await writeFile(forgedZip, forged);
    await assert.rejects(readFullArchive(forgedZip, 'password 123', join(dir, 'forged-stage')));
    const traversalZip = join(dir, 'traversal.zip'); await writeFile(traversalZip, withTraversal(archive, 'password 123'));
    const traversalStage = join(dir, 'traversal-stage');
    await assert.rejects(readFullArchive(traversalZip, 'password 123', traversalStage), /Invalid backup record/);
    await assert.rejects(access(traversalStage));
    await assert.rejects(access(join(dir, 'evil!')));
    await assert.rejects(writeFullArchive(join(dir, 'unsafe.zip'), 'password 123',
      [{ name: '../database', path: db }], { schema: 22, app: 'test' }), /Invalid/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('Windows tar reads the archive as a standard ZIP', { skip: process.platform !== 'win32' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-zip-reader-'));
  try {
    const db = join(dir, 'db'), zip = join(dir, 'backup.zip');
    await writeFile(db, 'private database bytes');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: db }], { schema: 22, app: 'test' });
    // Named by path: a shell's PATH may put GNU tar first, which reads "C:" as a remote host.
    const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    const names = execFileSync(tar, ['-tf', zip], { encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.deepEqual(names, ['manifest.json', 'payload.bin']);
    const manifest = JSON.parse(execFileSync(tar, ['-xOf', zip, 'manifest.json'], { encoding: 'utf8' }));
    assert.equal(manifest.format, 'tinywebui-full-backup');
    const payload = execFileSync(tar, ['-xOf', zip, 'payload.bin']);
    assert.equal(payload.includes(Buffer.from('private database bytes')), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
