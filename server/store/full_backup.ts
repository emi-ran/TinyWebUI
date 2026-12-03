import { DatabaseSync } from 'node:sqlite';
import { closeSync, openSync, unlinkSync } from 'node:fs';
import { SCHEMA_VERSION } from './schema.ts';
import type { BlobRow } from './files.ts';

/** Make a transactionally consistent copy, including changes still in the WAL. */
export function snapshotDatabase(db: DatabaseSync, destination: string): void {
  closeSync(openSync(destination, 'wx', 0o600));
  try { db.prepare('VACUUM INTO ?').run(destination); }
  catch (err) {
    try { unlinkSync(destination); } catch { /* retain the original error */ }
    throw err;
  }
}

/** MCP data can have its own WAL; snapshot an existing SQLite file without migrating it. */
export function snapshotExternalDatabase(source: string, destination: string): void {
  const db = new DatabaseSync(source, { readOnly: true });
  try { snapshotDatabase(db, destination); } finally { db.close(); }
}

/** Check a staged database without opening it through Store, which would migrate it. */
export function inspectBackupDatabase(path: string): number {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (typeof version !== 'number' || version < 1 || version > SCHEMA_VERSION) {
      throw new Error(`unsupported backup database schema ${String(version)} (this app supports up to ${SCHEMA_VERSION})`);
    }
    const integrity = db.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('backup database failed its integrity check');
    const tables = version === SCHEMA_VERSION ? ['chats', 'messages', 'users', 'sessions', 'file_versions'] : ['chats', 'messages'];
    for (const name of tables) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)) {
        throw new Error(`backup database is missing the ${name} table`);
      }
    }
    return version;
  } finally {
    db.close();
  }
}

/** Called only on an authenticated staged copy, before it replaces the live database. */
export function clearBackupSessions(path: string): void {
  const db = new DatabaseSync(path);
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get()) db.exec('DELETE FROM sessions');
  } finally { db.close(); }
}

/** The inventory comes from the same snapshot as the file and project rows. */
export function backupBlobs(path: string): Pick<BlobRow, 'hash' | 'size' | 'storage'>[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'file_blobs'").get()) {
      const version = db.prepare('PRAGMA user_version').get()?.user_version;
      if (typeof version === 'number' && version >= 21) throw new Error('Backup database is missing the file blob table');
      return [];
    }
    const rows = db.prepare('SELECT hash, size, storage FROM file_blobs').all();
    return rows.map(row => {
      if (typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash)
        || typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || row.size < 0
        || (row.storage !== 'local' && row.storage !== 'r2')) throw new Error('Invalid backup blob inventory');
      return { hash: row.hash, size: row.size, storage: row.storage };
    });
  } finally { db.close(); }
}
