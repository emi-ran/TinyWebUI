import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { FileHandle } from 'node:fs/promises';

// The ZIP has two stored entries. The second is one authenticated stream, so
// its encrypted record headers hide names and bind their order and sizes.
const FORMAT = 'tinywebui-full-backup';
const N = 131072, R = 8, P = 1, MAXMEM = 160 * 1024 * 1024;
const LIMIT = 0xffffffff;
const MANIFEST = 'manifest.json', PAYLOAD = 'payload.bin';
const MAX_HEADER = 2048;
const MAX_RECORDS = 100000;

export interface FullArchiveEntry { name: string; path: string }
export interface FullArchiveManifest {
  format: string;
  version: number;
  schema: number;
  app: string;
  date: string;
  kdf: { name: string; N: number; r: number; p: number; salt: string };
  /** Absent in archives made before the option existed, which always carry their files. */
  includesFiles?: boolean;
}

function allowed(name: string): boolean {
  if (['database', 'config', 'secrets', 'mcp'].includes(name)) return true;
  if (/^files\/[a-f0-9]{64}(?:\.r2)?$/.test(name)) return true;
  if (!name.startsWith('mcp-data/') || Buffer.byteLength(name) > 1024) return false;
  const parts = name.slice('mcp-data/'.length).split('/');
  return parts.every(part => part.length > 0 && part.length <= 128 && part !== '.' && part !== '..'
    && !/[\\:<>\"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

function keyFor(password: string, salt: Buffer): Promise<Buffer> {
  if (password.length < 8) throw new Error('Password must be at least 8 characters');
  return new Promise((resolve, reject) => scrypt(password, salt, 32, { N, r: R, p: P, maxmem: MAXMEM },
    (err, key) => err ? reject(err) : resolve(key)));
}

const crcOf = (bytes: Buffer) => crc32(bytes);

function localHeader(name: string, size: number, crc: number): Buffer {
  const n = Buffer.from(name), b = Buffer.alloc(30 + n.length);
  b.writeUInt32LE(0x04034b50, 0); b.writeUInt16LE(20, 4);
  b.writeUInt32LE(crc, 14); b.writeUInt32LE(size, 18); b.writeUInt32LE(size, 22);
  b.writeUInt16LE(n.length, 26); n.copy(b, 30);
  return b;
}
function centralHeader(name: string, size: number, crc: number, offset: number): Buffer {
  const n = Buffer.from(name), b = Buffer.alloc(46 + n.length);
  b.writeUInt32LE(0x02014b50, 0); b.writeUInt16LE(20, 4); b.writeUInt16LE(20, 6);
  b.writeUInt32LE(crc, 16); b.writeUInt32LE(size, 20); b.writeUInt32LE(size, 24);
  b.writeUInt16LE(n.length, 28); b.writeUInt32LE(offset, 42); n.copy(b, 46);
  return b;
}
function endHeader(centralSize: number, centralOffset: number): Buffer {
  const b = Buffer.alloc(22);
  b.writeUInt32LE(0x06054b50, 0); b.writeUInt16LE(2, 8); b.writeUInt16LE(2, 10);
  b.writeUInt32LE(centralSize, 12); b.writeUInt32LE(centralOffset, 16);
  return b;
}
async function writeAt(file: FileHandle, bytes: Buffer, offset: number): Promise<void> {
  let at = 0;
  while (at < bytes.length) {
    const { bytesWritten } = await file.write(bytes, at, bytes.length - at, offset + at);
    if (!bytesWritten) throw new Error('Unable to write backup');
    at += bytesWritten;
  }
}
async function readAt(file: FileHandle, size: number, offset: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size); let at = 0;
  while (at < size) {
    const result = await file.read(bytes, at, size - at, offset + at);
    if (!result.bytesRead) throw new Error('Truncated backup');
    at += result.bytesRead;
  }
  return bytes;
}

/** Write a ZIP without buffering the archive or any source file in memory. */
export async function writeFullArchive(destination: string, password: string, entries: FullArchiveEntry[],
  info: { schema: number; app: string; date?: string; includesFiles?: boolean }): Promise<FullArchiveManifest> {
  if (entries.length > MAX_RECORDS) throw new Error('Backup contains too many files');
  const names = new Set<string>();
  const records: { name: string; path: string; header: Buffer; size: number }[] = [];
  let plainSize = 4;
  for (const entry of entries) {
    if (!allowed(entry.name) || names.has(entry.name)) throw new Error('Invalid or duplicate backup entry');
    names.add(entry.name);
    const source = await lstat(entry.path);
    if (!source.isFile() || !Number.isSafeInteger(source.size)) throw new Error('Backup source is not a regular file');
    const header = Buffer.from(JSON.stringify({ name: entry.name, size: source.size }));
    if (header.length > MAX_HEADER) throw new Error('Backup entry name is too long');
    plainSize += 4 + header.length + source.size;
    records.push({ name: entry.name, path: entry.path, header, size: source.size });
  }
  if (!names.has('database')) throw new Error('Backup database is missing');
  const manifest: FullArchiveManifest = {
    format: FORMAT, version: 1, schema: info.schema, app: info.app, date: info.date ?? new Date().toISOString(),
    kdf: { name: 'scrypt', N, r: R, p: P, salt: randomBytes(16).toString('hex') }
  };
  if (info.includesFiles !== undefined) manifest.includesFiles = info.includesFiles;
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const payloadSize = 12 + plainSize + 16;
  if (!Number.isSafeInteger(payloadSize) || payloadSize >= LIMIT - 4096) throw new Error('Backup exceeds the ZIP size limit of 4 GiB');
  const mHeader = localHeader(MANIFEST, manifestBytes.length, crcOf(manifestBytes));
  const pOffset = mHeader.length + manifestBytes.length;
  const pHeader = localHeader(PAYLOAD, payloadSize, 0);
  const centralOffset = pOffset + pHeader.length + payloadSize;
  if (!Number.isSafeInteger(centralOffset) || centralOffset + 256 >= LIMIT) throw new Error('Backup exceeds the ZIP size limit of 4 GiB');
  const key = await keyFor(password, Buffer.from(manifest.kdf.salt, 'hex'));
  const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(manifestBytes);
  const file = await open(destination, 'wx', 0o600);
  let pos = 0, crc = 0;
  try {
    const write = async (bytes: Buffer) => { await writeAt(file, bytes, pos); pos += bytes.length; };
    const writePayload = async (bytes: Buffer) => { crc = crc32(bytes, crc); await write(bytes); };
    const encrypt = async (bytes: Buffer) => { await writePayload(cipher.update(bytes)); };
    await write(mHeader); await write(manifestBytes); await write(pHeader); await writePayload(nonce);
    for (const record of records) {
      const length = Buffer.alloc(4); length.writeUInt32LE(record.header.length);
      await encrypt(length); await encrypt(record.header);
      let read = 0;
      const expectedHash = /^files\/([a-f0-9]{64})$/.exec(record.name)?.[1];
      const hash = expectedHash ? createHash('sha256') : null;
      for await (const chunk of createReadStream(record.path)) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        read += bytes.length;
        if (read > record.size) throw new Error('A backup source changed while being read');
        hash?.update(bytes);
        await encrypt(bytes);
      }
      if (read !== record.size) throw new Error('A backup source changed while being read');
      if (hash && hash.digest('hex') !== expectedHash) throw new Error('A library blob changed while being read');
    }
    await encrypt(Buffer.alloc(4));
    await writePayload(cipher.final()); await writePayload(cipher.getAuthTag());
    if (pos !== centralOffset) throw new Error('Backup size mismatch');
    const central = Buffer.concat([
      centralHeader(MANIFEST, manifestBytes.length, crcOf(manifestBytes), 0),
      centralHeader(PAYLOAD, payloadSize, crc, pOffset)
    ]);
    await write(central); await write(endHeader(central.length, centralOffset));
    await writeAt(file, localHeader(PAYLOAD, payloadSize, crc), pOffset);
    await file.sync();
    return manifest;
  } catch (err) {
    await file.close(); await rm(destination, { force: true }); throw err;
  } finally {
    key.fill(0);
    await file.close().catch(() => {});
  }
}

/** Authenticate first, then extract only allowed records into a new private directory. */
export async function readFullArchive(source: string, password: string, staging: string): Promise<FullArchiveManifest> {
  const input = await open(source, 'r');
  let made = false;
  try {
    const size = (await input.stat()).size;
    if (size > LIMIT || size < 120) throw new Error('Invalid ZIP size');
    const first = await readAt(input, 30 + MANIFEST.length, 0);
    const manifestSize = first.readUInt32LE(18);
    if (manifestSize > 4096 || !first.equals(localHeader(MANIFEST, manifestSize, first.readUInt32LE(14)))) throw new Error('Invalid backup ZIP');
    const manifestBytes = await readAt(input, manifestSize, first.length);
    if (crcOf(manifestBytes) !== first.readUInt32LE(14)) throw new Error('Invalid backup manifest');
    let manifest: FullArchiveManifest;
    try { manifest = JSON.parse(manifestBytes.toString('utf8')); } catch { throw new Error('Invalid backup manifest'); }
    if (!manifest || manifest.format !== FORMAT || manifest.version !== 1 || !Number.isInteger(manifest.schema) || manifest.schema < 1
      || typeof manifest.app !== 'string' || typeof manifest.date !== 'string' || !manifest.kdf || manifest.kdf.name !== 'scrypt'
      || manifest.kdf.N !== N || manifest.kdf.r !== R || manifest.kdf.p !== P
      || typeof manifest.kdf.salt !== 'string' || !/^[a-f0-9]{32}$/.test(manifest.kdf.salt)
      || (manifest.includesFiles !== undefined && typeof manifest.includesFiles !== 'boolean')) throw new Error('Unsupported backup manifest');
    const pOffset = first.length + manifestSize;
    const pHeader = await readAt(input, 30 + PAYLOAD.length, pOffset);
    const pSize = pHeader.readUInt32LE(18), pCrc = pHeader.readUInt32LE(14);
    if (pSize < 32 || !pHeader.equals(localHeader(PAYLOAD, pSize, pCrc))) throw new Error('Invalid backup payload');
    const pStart = pOffset + pHeader.length, centralOffset = pStart + pSize;
    const central = Buffer.concat([
      centralHeader(MANIFEST, manifestSize, crcOf(manifestBytes), 0),
      centralHeader(PAYLOAD, pSize, pCrc, pOffset)
    ]);
    const end = endHeader(central.length, centralOffset);
    if (size !== centralOffset + central.length + end.length
      || !(await readAt(input, central.length, centralOffset)).equals(central)
      || !(await readAt(input, end.length, centralOffset + central.length)).equals(end)) throw new Error('Invalid backup ZIP directory');
    const key = await keyFor(password, Buffer.from(manifest.kdf.salt, 'hex'));
    await mkdir(staging, { mode: 0o700 }); made = true;
    const plainPath = join(staging, '.payload');
    const plain = await open(plainPath, 'wx', 0o600);
    try {
      const nonce = await readAt(input, 12, pStart), tag = await readAt(input, 16, pStart + pSize - 16);
      const decipher = createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(manifestBytes); decipher.setAuthTag(tag);
      let crc = crc32(nonce), pos = pStart + 12, written = 0;
      const endCipher = pStart + pSize - 16;
      while (pos < endCipher) {
        const bytes = await readAt(input, Math.min(1024 * 1024, endCipher - pos), pos);
        crc = crc32(bytes, crc); pos += bytes.length;
        const decoded = decipher.update(bytes);
        await writeAt(plain, decoded, written); written += decoded.length;
      }
      crc = crc32(tag, crc);
      if (crc !== pCrc) throw new Error('Backup payload is damaged');
      const last = decipher.final();
      await writeAt(plain, last, written);
    } finally { key.fill(0); await plain.close(); }
    const decoded = await open(plainPath, 'r');
    try {
      const decodedSize = (await decoded.stat()).size, names = new Set<string>();
      let pos = 0;
      for (;;) {
        const length = (await readAt(decoded, 4, pos)).readUInt32LE(); pos += 4;
        if (!length) break;
        if (length > MAX_HEADER || names.size >= MAX_RECORDS) throw new Error('Invalid backup record');
        let record: { name: unknown; size: unknown };
        try { record = JSON.parse((await readAt(decoded, length, pos)).toString('utf8')); }
        catch { throw new Error('Invalid backup record'); }
        pos += length;
        if (!record || typeof record.name !== 'string' || !allowed(record.name) || names.has(record.name)
          || typeof record.size !== 'number' || !Number.isSafeInteger(record.size) || record.size < 0 || record.size > decodedSize - pos) {
          throw new Error('Invalid backup record');
        }
        names.add(record.name);
        const target = join(staging, ...record.name.split('/'));
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        const output = await open(target, 'wx', 0o600);
        try {
          let remaining = record.size, written = 0;
          while (remaining) {
            const bytes = await readAt(decoded, Math.min(1024 * 1024, remaining), pos);
            await writeAt(output, bytes, written); pos += bytes.length; written += bytes.length; remaining -= bytes.length;
          }
        } finally { await output.close(); }
      }
      if (pos !== decodedSize || !names.has('database')) throw new Error('Incomplete backup records');
    } finally { await decoded.close(); }
    await rm(plainPath);
    return manifest;
  } catch (err) {
    if (made) await rm(staging, { recursive: true, force: true });
    throw err;
  } finally { await input.close(); }
}
