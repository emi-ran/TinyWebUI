import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdtemp, open, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backupBlobs, snapshotExternalDatabase } from '../store/full_backup.ts';
import { writeFullArchive, type FullArchiveEntry, type FullArchiveManifest } from './full_archive.ts';
import type { Store } from '../store/index.ts';
import type { Library } from '../files/library.ts';

interface FullBackupPaths {
  config: string | null;
  secrets: string | null;
  mcp: string | null;
  mcpData: string;
}

async function optionalInfo(path: string) {
  try { return await lstat(path); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null; throw err; }
}

async function isSqlite(path: string): Promise<boolean> {
  const file = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(16);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    return bytesRead === 16 && bytes.equals(Buffer.from('SQLite format 3\0'));
  } finally { await file.close(); }
}

/**
 * Build from a database snapshot while library blob cleanup is held back. Without files, local contents are left out
 * but the R2 location markers stay, so R2-stored files remain reachable after a restore.
 */
export async function createFullBackup(destination: string, password: string, deps: {
  store: Pick<Store, 'snapshot' | 'schemaVersion'>; library: Pick<Library, 'directory' | 'withBackupLock'>; paths: FullBackupPaths; app: string;
  includeFiles?: boolean
}): Promise<FullArchiveManifest> {
  const includeFiles = deps.includeFiles !== false;
  if (!deps.paths.config || !deps.paths.secrets || !deps.paths.mcp) {
    throw new Error('Full backup needs file-based config, secrets and MCP settings');
  }
  const work = await mkdtemp(join(tmpdir(), 'tinywebui-full-backup-'));
  try {
    return await deps.library.withBackupLock(async () => {
      const db = join(work, 'database');
      deps.store.snapshot(db);
      const entries: FullArchiveEntry[] = [{ name: 'database', path: db }];
      for (const name of ['config', 'secrets', 'mcp'] as const) {
        const source = deps.paths[name]!;
        const info = await optionalInfo(source);
        if (!info) continue;
        if (!info.isFile()) throw new Error('Backup settings source is not a regular file');
        if (info.size > 16 * 1024 * 1024) throw new Error('Backup ' + name + ' exceeds 16 MiB');
        const dest = join(work, name);
        await copyFile(source, dest);
        entries.push({ name, path: dest });
      }
      const filesDir = deps.library.directory();
      const inventory = backupBlobs(db);
      for (const blob of inventory) {
        if (blob.storage === 'local' && !includeFiles) continue;
        const name = blob.hash + (blob.storage === 'r2' ? '.r2' : '');
        const path = join(filesDir, name), info = await lstat(path);
        if (!info.isFile()) throw new Error('Library blob is not a regular file');
        if (blob.storage === 'local') {
          if (info.size !== blob.size) throw new Error('Library blob size does not match its database');
          const hash = createHash('sha256');
          for await (const chunk of createReadStream(path)) hash.update(chunk);
          if (hash.digest('hex') !== blob.hash) throw new Error('Library blob does not match its database');
        } else if (info.size < 1 || info.size > 4096) throw new Error('R2 location marker is invalid');
        entries.push({ name: 'files/' + name, path });
      }
      // Preserve extra content-addressed blobs as well; ignore transient uploads.
      const known = new Set(entries.map(entry => entry.name));
      const filesInfo = await optionalInfo(filesDir);
      if (filesInfo) {
        if (!filesInfo.isDirectory()) throw new Error('Library path is not a directory');
        for (const name of await readdir(filesDir)) {
          if (!/^[a-f0-9]{64}(?:\.r2)?$/.test(name) || known.has('files/' + name)) continue;
          if (!includeFiles && !name.endsWith('.r2')) continue;
          entries.push({ name: 'files/' + name, path: join(filesDir, name) });
        }
      }
      let serial = 0;
      const collectMcp = async (directory: string, relative: string): Promise<void> => {
        const info = await optionalInfo(directory);
        if (!info) return;
        if (!info.isDirectory()) throw new Error('MCP data path is not a directory');
        const children = await readdir(directory, { withFileTypes: true });
        const sqlite = new Set<string>();
        for (const child of children) {
          if (!child.isFile() || /-(?:wal|shm|journal)$/.test(child.name)) continue;
          if (await isSqlite(join(directory, child.name))) sqlite.add(child.name);
        }
        for (const child of children) {
          const path = join(directory, child.name);
          const rel = relative ? relative + '/' + child.name : child.name;
          if (child.isDirectory()) {
            if ((relative === 'tinycontext' || relative === 'tinysearch') && child.name === 'models') continue;
            await collectMcp(path, rel);
          } else if (child.isFile()) {
            if (/-(?:wal|shm|journal)$/.test(child.name) && sqlite.has(child.name.replace(/-(?:wal|shm|journal)$/, ''))) continue;
            if (sqlite.has(child.name)) {
              const copy = join(work, 'mcp-snapshot-' + serial++);
              snapshotExternalDatabase(path, copy);
              entries.push({ name: 'mcp-data/' + rel, path: copy });
            } else entries.push({ name: 'mcp-data/' + rel, path });
          } else throw new Error('MCP data contains a link or unsupported file');
        }
      };
      await collectMcp(deps.paths.mcpData, '');
      return await writeFullArchive(destination, password, entries,
        { schema: deps.store.schemaVersion(), app: deps.app, includesFiles: includeFiles });
    });
  } finally { await rm(work, { recursive: true, force: true }); }
}
