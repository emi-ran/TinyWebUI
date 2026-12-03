import { Readable } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { mkdir, open as openFile, rename, unlink, readFile, writeFile, readdir, lstat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { HttpError } from '../http.ts';
import { logger } from '../log.ts';
import type { Store } from '../store/index.ts';
import type { Scope } from '../store/scope.ts';
import type { Config } from '../config/config.ts';
import type { BlobRow, FileRow, NewFile } from '../store/files.ts';
import { defaultModel, effectiveConfig } from '../config/models.ts';
import { r2Delete, r2Location, r2Request, type R2Config } from './r2.ts';
import type { StorageUsageReply, TestReply } from '../../shared/api.ts';
import { extractText } from './documents.ts';
import { KEPT_BLOBS } from './kept_blobs.ts';
import { versionableText } from '../../shared/files.ts';

const log = logger('files');

/** A dedicated endpoint only inherits the main key when both origins match. */
export function documentConnection(config: Config): { baseUrl: string; apiKey: string; model: string } {
  const fallback = effectiveConfig(config, defaultModel(config));
  const baseUrl = config.documentModelBaseUrl.trim() || fallback.baseUrl;
  let apiKey = config.documentModelApiKey.trim();
  if (!apiKey && fallback.apiKey && fallback.baseUrl && baseUrl) {
    try { if (new URL(fallback.baseUrl).origin === new URL(baseUrl).origin) apiKey = fallback.apiKey; } catch { /* no safe fallback */ }
  }
  return { baseUrl, apiKey, model: config.documentModel.trim() };
}

export interface Library {
  directory(): string;
  withBackupLock<T>(fn: () => Promise<T>): Promise<T>;
  save(stream: Readable, meta: Omit<NewFile, 'hash' | 'size' | 'storage'>, userId: Scope, signal?: AbortSignal): Promise<FileRow & { existing: boolean }>;
  replaceText(bytes: Buffer, fileId: string, userId: Scope, expectedHash: string, signal?: AbortSignal, allowed?: () => boolean): Promise<{ file: FileRow; version: number; unchanged: boolean }>;
  restoreVersion(fileId: string, version: number | undefined, userId: Scope, allowed?: () => boolean): Promise<{ file: FileRow; version: number; unchanged: boolean }>;
  saveOriginal(stream: Readable, fileId: string, userId: Scope, signal?: AbortSignal): Promise<FileRow>;
  savePageImage(stream: Readable, fileId: string, page: number, userId: Scope, signal?: AbortSignal): Promise<void>;
  open(hash: string): Promise<Readable>;
  remove(fileId: string, userId: Scope): Promise<void>;
  sweep(): Promise<void>;
  usage(userId: Scope): Promise<StorageUsageReply>;
  testR2(): Promise<TestReply>;
}
export function createLibrary(deps: { store: Store; dbPath: string; config(): Config }): Library {
  let temporary: string | undefined;
  const directory = () => process.env.TINYWEBUI_FILES_DIR ? resolve(process.env.TINYWEBUI_FILES_DIR)
    : deps.dbPath === ':memory:' ? (temporary ??= mkdtempSync(join(tmpdir(), 'tinywebui-files-')))
    : join(dirname(resolve(deps.dbPath)), 'tinywebui-files');
  const configR2 = (): R2Config | null => {
    const c = deps.config();
    return c.r2Endpoint && c.r2Bucket && c.r2AccessKeyId && c.r2SecretAccessKey
      ? { endpoint: c.r2Endpoint, bucket: c.r2Bucket, accessKeyId: c.r2AccessKeyId, secretAccessKey: c.r2SecretAccessKey } : null;
  };
  const marker = (hash: string) => join(directory(), `${hash}.r2`);
  const isPresent = async (path: string) => { try { await lstat(path); return true; } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false; throw err; } };
  // A restore without files leaves the blobs it found here listed; cleanup never deletes those (see restore's keepLibrary).
  const keptBlobs = async (): Promise<Set<string>> => {
    let text: string;
    try { text = await readFile(join(directory(), KEPT_BLOBS), 'utf8'); }
    catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return new Set(); throw err; }
    const value: unknown = JSON.parse(text);
    if (!Array.isArray(value) || !value.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash))) throw new Error('Kept blob list is damaged');
    return new Set<string>(value);
  };
  const unlinkMissing = async (path: string) => { try { await unlink(path); } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; } };
  const backend = async (hash: string): Promise<R2Config> => {
    const c = configR2();
    if (!c) throw new HttpError(503, 'R2 blob is unavailable: its storage is not configured');
    let location: string;
    try { location = await readFile(marker(hash), 'utf8'); } catch { throw new HttpError(503, 'R2 blob is unavailable: its storage location is missing'); }
    if (location !== r2Location(c)) throw new HttpError(503, 'R2 blob is unavailable: configure its original endpoint and bucket');
    return c;
  };
  let tail = Promise.resolve();
  const lock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const previous = tail; let release!: () => void;
    tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await fn(); } finally { release(); }
  };
  const deleteRemote = async (config: R2Config, hash: string) => {
    await r2Delete(config, hash);
    await unlinkMissing(marker(hash));
  };
  const saveBlob = async <T>(stream: Readable, attach: (blob: Omit<BlobRow, 'created_at'>) => T, signal?: AbortSignal): Promise<T> => {
    const dir = directory(); await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = join(dir, `.upload-${randomUUID()}`), file = await openFile(tmp, 'wx', 0o600);
    const digest = createHash('sha256'); let size = 0;
    try {
      try {
        for await (const part of stream.iterator({ destroyOnReturn: false })) {
          signal?.throwIfAborted();
          const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
          size += chunk.length;
          if (size > deps.config().fileMaxMb * 1024 * 1024) throw new HttpError(413, 'File exceeds the upload limit');
          digest.update(chunk); await file.writeFile(chunk);
        }
      } finally { await file.close(); }
      const hash = digest.digest('hex');
      return await lock(async () => {
        signal?.throwIfAborted();
        const existing = deps.store.files.blob(hash), quota = deps.config().storageQuotaMb * 1024 * 1024;
        if (!existing && quota && deps.store.files.blobBytes() + size > quota) throw new HttpError(413, 'Storage quota exceeded');
        if (existing?.storage === 'r2') await backend(hash);
        // A restored database can name a local blob whose file did not come with it: the upload brings it back.
        const repair = existing?.storage === 'local' && !(await isPresent(join(dir, hash)));
        const remote = !existing && size > deps.config().r2ThresholdMb * 1024 * 1024 ? configR2() : null;
        const blob: Omit<BlobRow, 'created_at'> = { hash, size, storage: existing?.storage ?? (remote ? 'r2' : 'local') };
        let made = false;
        try {
          if (!existing || repair) {
            if (remote) {
              // No blob row exists for this hash (checked under the lock), so a marker already here is a
              // leftover from a crash and names no blob we still know: replace it.
              await writeFile(marker(hash), r2Location(remote), { mode: 0o600 });
              try { await r2Request(remote, 'PUT', hash, { path: tmp, size, hash }, signal); }
              catch (err) { await deleteRemote(remote, hash).catch(() => {}); throw err; }
            } else await rename(tmp, join(dir, hash));
            made = true;
          }
          signal?.throwIfAborted();
          return attach(blob);
        } catch (err) {
          if (made) {
            if (remote) await deleteRemote(remote, hash).catch(() => {});
            else await unlinkMissing(join(dir, hash));
          }
          throw err;
        }
      });
    } finally { await unlinkMissing(tmp); }
  };
  // A blob is forgotten only after its object is gone, so a failed remote delete keeps the row for the next sweep.
  // Each blob is handled on its own: one failure is logged and must not stop the others.
  const sweep = async () => lock(async () => {
    const failed = (what: string, err: unknown) => log.warn(`could not clean up ${what}; it stays for a later sweep: ${err instanceof Error ? err.message : String(err)}`);
    const kept = await keptBlobs();
    for (const blob of deps.store.files.unreferencedBlobs()) {
      if (kept.has(blob.hash)) continue;
      try {
        if (blob.storage === 'r2') {
          await r2Delete(await backend(blob.hash), blob.hash);
          deps.store.files.deleteBlob(blob.hash);
          await unlinkMissing(marker(blob.hash));
        } else {
          await unlinkMissing(join(directory(), blob.hash));
          deps.store.files.deleteBlob(blob.hash);
        }
      } catch (err) { failed(`blob ${blob.hash.slice(0, 12)}`, err); }
    }
    let names: string[];
    try { names = await readdir(directory()); } catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return; throw err; }
    for (const name of names) {
      const match = /^([a-f0-9]{64})\.r2$/.exec(name);
      if (!match || deps.store.files.blob(match[1]) || kept.has(match[1])) continue;
      try { await deleteRemote(await backend(match[1]), match[1]); }
      catch (err) { failed(`marker ${match[1].slice(0, 12)}`, err); }
    }
  });
  // Cleanup runs after a change that already succeeded, so its failure is logged, never reported to the client.
  const tidy = async () => { try { await sweep(); } catch (err) { log.warn(`cleanup after a change failed; the blobs stay for a later sweep: ${err instanceof Error ? err.message : String(err)}`); } };
  return {
    directory,
    withBackupLock: lock,
    async replaceText(bytes, fileId, userId, expectedHash, signal, allowed) {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const result = await saveBlob(Readable.from([bytes]), blob => {
        const file = deps.store.files.get(fileId, userId);
        if (!file || !versionableText(file) || (allowed && !allowed())) throw new Error('File not found or not accessible');
        return deps.store.files.replaceContent(fileId, blob, text, userId, expectedHash);
      }, signal);
      await tidy(); return result;
    },
    async restoreVersion(fileId, version, userId, allowed) {
      const file = deps.store.files.get(fileId, userId); if (!file) throw new HttpError(404, 'File not found');
      if (!versionableText(file)) throw new Error('Only text files can be restored');
      const versions = deps.store.files.versions(fileId, userId);
      const selected = version === undefined ? versions[1] : versions.find(v => v.version === version);
      if (!selected || selected.current) throw new Error(`Invalid version. Available earlier versions: ${versions.filter(v => !v.current).map(v => `${v.version} (${new Date(v.created_at).toISOString()}, ${v.size} bytes)`).join(', ') || 'none'}`);
      const parts: Buffer[] = []; for await (const part of await this.open(selected.hash)) parts.push(Buffer.from(part));
      return this.replaceText(Buffer.concat(parts), fileId, userId, file.hash, undefined, allowed);
    },
    async save(stream, meta, userId, signal) {
      if (meta.projectId && !deps.store.projects.get(meta.projectId, userId)) throw new HttpError(404, 'Project not found');
      if (meta.chatId && !deps.store.chats.get(meta.chatId, userId)) throw new HttpError(404, 'Chat not found');
      const saved = await saveBlob(stream, blob => {
        if (meta.chatId && !deps.store.chats.get(meta.chatId, userId)) throw new HttpError(404, 'Chat not found');
        const result = deps.store.files.add({ ...meta, ...blob }, userId);
        return { ...result.file, existing: result.existing };
      }, signal);
      if (!saved.existing && saved.kind === 'image') {
        deps.store.files.upsertPage(saved.id, { page: 1, status: 'needs_read', image_hash: saved.hash }, userId);
        deps.store.files.set(saved.id, { page_count: 1, read_mode: 'on_demand', status: 'partial' }, userId);
      } else if (!saved.existing && saved.kind !== 'pdf' && saved.kind !== 'audio') {
        try {
          const parts: Buffer[] = [];
          for await (const part of await this.open(saved.hash)) parts.push(Buffer.from(part));
          const bytes = Buffer.concat(parts);
          const text = saved.source === 'model' ? bytes.toString('utf8') : await extractText(bytes, saved.name);
          deps.store.files.upsertPage(saved.id, { page: 1, status: 'text', text, text_source: 'layer' }, userId);
          deps.store.files.set(saved.id, { page_count: 1, status: 'ready' }, userId);
        } catch (err) {
          if (saved.kind === 'text' || saved.kind === 'document') deps.store.files.set(saved.id, { status: 'failed', error: err instanceof Error ? err.message : 'Text extraction failed' }, userId);
        }
      }
      return { ...(deps.store.files.get(saved.id, userId) ?? saved), existing: saved.existing };
    },
    async saveOriginal(stream, fileId, userId, signal) {
      if (!deps.store.files.get(fileId, userId)) throw new HttpError(404, 'File not found');
      const result = await saveBlob(stream, blob => {
        if (!deps.store.files.setOriginal(fileId, blob, userId)) throw new HttpError(404, 'File not found');
        return deps.store.files.get(fileId, userId)!;
      }, signal);
      await tidy(); return result;
    },
    async savePageImage(stream, fileId, page, userId, signal) {
      if (!deps.store.files.getPage(fileId, page, userId)) throw new HttpError(404, 'File page not found');
      await saveBlob(stream, blob => {
        const file = deps.store.files.get(fileId, userId);
        if (!file) throw new HttpError(404, 'File not found');
        if (file.page_count !== null) throw new HttpError(409, 'Page upload is complete');
        if (!deps.store.files.attachPageBlob(fileId, page, blob, userId)) throw new HttpError(404, 'File page not found');
      }, signal);
      await tidy();
    },
    async open(hash) {
      if (!/^[a-f0-9]{64}$/.test(hash)) throw new HttpError(404, 'File blob not found');
      const blob = deps.store.files.blob(hash); if (!blob) throw new HttpError(404, 'File blob not found');
      if (blob.storage === 'local') {
        // Opened here, not by the caller's stream, so a missing file is a clean error before any response headers.
        const handle = await openFile(join(directory(), hash), 'r').catch((err: NodeJS.ErrnoException) => {
          if (err.code === 'ENOENT') throw new HttpError(404, 'This file is not stored on this computer');
          throw err;
        });
        return handle.createReadStream();
      }
      const response = await r2Request(await backend(hash), 'GET', hash);
      if (!response.body) throw new HttpError(503, 'R2 returned no file data');
      return Readable.fromWeb(response.body as import('node:stream/web').ReadableStream);
    },
    async remove(fileId, userId) { if (!deps.store.files.remove(fileId, userId)) throw new HttpError(404, 'File not found'); await tidy(); },
    sweep,
    async usage(userId) {
      const rows = deps.store.files.usage(userId), byKind: StorageUsageReply['byKind'] = [];
      for (const row of rows) {
        let item = byKind.find(x => x.kind === row.kind);
        if (!item) { item = { kind: row.kind, localBytes: 0, localCount: 0, r2Bytes: 0, r2Count: 0 }; byKind.push(item); }
        if (row.storage === 'local') { item.localBytes += row.bytes; item.localCount += row.count; }
        else { item.r2Bytes += row.bytes; item.r2Count += row.count; }
      }
      return { totalBytes: rows.reduce((n, x) => n + x.bytes, 0), quotaBytes: deps.config().storageQuotaMb * 1024 * 1024, r2Configured: Boolean(configR2()), byKind };
    },
    async testR2() {
      const config = configR2(); if (!config) return { ok: false, message: 'R2 endpoint, bucket and credentials are required' };
      const dir = directory(); await mkdir(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `.probe-${randomUUID()}`), key = `probe-${randomUUID()}`, body = Buffer.from('TinyWebUI storage probe');
      try {
        await writeFile(path, body, { mode: 0o600, flag: 'wx' });
        await r2Request(config, 'PUT', key, { path, size: body.length, hash: createHash('sha256').update(body).digest('hex') });
        const response = await r2Request(config, 'GET', key);
        if (!Buffer.from(await response.arrayBuffer()).equals(body)) throw new Error('R2 returned different probe content');
        await r2Delete(config, key);
        return { ok: true, message: 'R2 connection succeeded' };
      } catch (err) { await r2Delete(config, key).catch(() => {}); return { ok: false, message: err instanceof Error ? err.message : 'R2 connection failed' }; }
      finally { await unlinkMissing(path); }
    }
  };
}
