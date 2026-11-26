import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** SQLite's OS lock is released even when the owning process is killed. */
export function lockDatabaseInstance(database: string): () => void {
  if (database === ':memory:') return () => {};
  const path = resolve(database) + '.tinywebui-lock';
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(path);
  try {
    lock.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS instance_lock(id INTEGER)');
  } catch (err) {
    lock.close();
    if (err instanceof Error && /locked|busy/i.test(err.message)) throw new Error('Database is in use by another TinyWebUI process');
    throw err;
  }
  return () => {
    try { lock.exec('ROLLBACK'); } catch { /* already closed */ }
    try { lock.close(); } catch { /* already closed */ }
  };
}
