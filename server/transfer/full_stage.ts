import { createHash } from 'node:crypto';
import { createReadStream, writeFileSync } from 'node:fs';
import { lstat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { backupBlobs, clearBackupSessions, inspectBackupDatabase } from '../store/full_backup.ts';
import { SCHEMA_VERSION } from '../store/index.ts';
import { readFullArchive, type FullArchiveManifest } from './full_archive.ts';

/** Written into a stage whose backup carries no local files, so the restore keeps the ones already here. */
export const FILES_EXCLUDED_MARK = '.files-excluded';

/**
 * A staging directory is usable only after authenticating the complete archive,
 * checking the database and every blob it references, and ending its sessions.
 * A backup without files is checked the same way except that local blobs are not in it.
 */
export async function stageFullBackup(archive: string, password: string, staging: string): Promise<FullArchiveManifest> {
  const manifest = await readFullArchive(archive, password, staging);
  try {
    if (manifest.schema > SCHEMA_VERSION) throw new Error('Backup database is newer than this TinyWebUI');
    const db = join(staging, 'database');
    if (inspectBackupDatabase(db) !== manifest.schema) throw new Error('Backup database schema does not match its manifest');
    const withFiles = manifest.includesFiles !== false;
    for (const blob of backupBlobs(db)) {
      if (blob.storage === 'local' && !withFiles) continue;
      const path = join(staging, 'files', blob.hash + (blob.storage === 'r2' ? '.r2' : ''));
      const info = await lstat(path);
      if (!info.isFile()) throw new Error('Backup blob is missing');
      if (blob.storage === 'r2') {
        if (info.size < 1 || info.size > 4096) throw new Error('Backup R2 location is invalid');
        continue;
      }
      if (info.size !== blob.size) throw new Error('Backup blob size does not match its database');
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(path)) hash.update(chunk);
      if (hash.digest('hex') !== blob.hash) throw new Error('Backup blob does not match its database');
    }
    clearBackupSessions(db);
    if (!withFiles) writeFileSync(join(staging, FILES_EXCLUDED_MARK), '', { mode: 0o600 });
    return manifest;
  } catch (err) {
    await rm(staging, { recursive: true, force: true });
    throw err;
  }
}
