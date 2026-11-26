import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { clearBackupSessions, inspectBackupDatabase } from '../server/store/full_backup.ts';

test('a live database snapshot includes WAL data and staged sessions can be cleared', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-snapshot-'));
  const store = new Store(join(dir, 'live.db'));
  const snapshot = join(dir, 'copy.db');
  try {
    store.chats.create({ id: 'snapshot-chat', title: 'Snapshot' }, null);
    store.messages.add('snapshot-chat', { role: 'user', content: 'hello', images: [{ mime: 'image/png', data: 'AAAA' }] });
    store.db.prepare("INSERT INTO users (id, created_at) VALUES ('u', 1)").run();
    store.db.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('token', 'u', 1, 2)").run();
    store.snapshot(snapshot);
    assert.equal(inspectBackupDatabase(snapshot), SCHEMA_VERSION);
    if (process.platform !== 'win32') assert.equal(statSync(snapshot).mode & 0o077, 0);
    const copy = new Store(snapshot);
    try {
      assert.equal(copy.chats.get('snapshot-chat', null)?.title, 'Snapshot');
      assert.equal(JSON.parse(copy.messages.list('snapshot-chat')[0].images_json!)[0].data, 'AAAA');
    } finally { copy.close(); }
    clearBackupSessions(snapshot);
    const staged = new DatabaseSync(snapshot, { readOnly: true });
    try { assert.equal(staged.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 0); }
    finally { staged.close(); }
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 1);
    assert.throws(() => store.snapshot(snapshot));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a database with a newer schema is refused before opening it as a Store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-snapshot-'));
  const path = join(dir, 'future.db');
  try {
    const db = new DatabaseSync(path);
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    db.close();
    assert.throws(() => inspectBackupDatabase(path), /unsupported backup database schema/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
