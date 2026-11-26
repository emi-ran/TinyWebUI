import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { writeFullArchive } from '../server/transfer/full_archive.ts';
import { stageFullBackup } from '../server/transfer/full_stage.ts';
import { snapshotExternalDatabase } from '../server/store/full_backup.ts';

test('Space and project records and their blobs survive staging', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-full-stage-'));
  const store = new Store(join(dir, 'source.db'));
  try {
    const project = store.projects.create('Research', null)!;
    const entries = [];
    for (const [name, projectId, content] of [
      ['space.txt', null, 'Space bytes'],
      ['project.txt', project.id, 'Project bytes']
    ] as const) {
      const bytes = Buffer.from(content), hash = createHash('sha256').update(bytes).digest('hex');
      const path = join(dir, hash);
      await writeFile(path, bytes);
      const file = store.files.add({ name, projectId, hash, size: bytes.length, mime: 'text/plain',
        kind: 'text', storage: 'local', source: 'upload' }, null).file;
      store.files.upsertPage(file.id, { page: 1, status: 'text', text: content, text_source: 'layer' }, null);
      entries.push({ name: 'files/' + hash, path });
    }
    const snapshot = join(dir, 'snapshot.db');
    store.snapshot(snapshot);
    const zip = join(dir, 'full.zip');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: snapshot }, ...entries],
      { schema: SCHEMA_VERSION, app: 'test' });
    const staged = join(dir, 'staged');
    await stageFullBackup(zip, 'password 123', staged);
    const copy = new Store(join(staged, 'database'));
    try {
      for (const [projectId, expected] of [[null, 'Space bytes'], [project.id, 'Project bytes']] as const) {
        const files = copy.files.list(null, projectId);
        assert.equal(files.length, 1);
        assert.equal((await readFile(join(staged, 'files', files[0].hash))).toString(), expected);
        assert.equal(copy.files.getPage(files[0].id, 1, null)?.text, expected);
      }
    } finally { copy.close(); }
    const missingZip = join(dir, 'missing.zip');
    await writeFullArchive(missingZip, 'password 123', [{ name: 'database', path: snapshot }],
      { schema: SCHEMA_VERSION, app: 'test' });
    const missingStage = join(dir, 'missing-stage');
    await assert.rejects(stageFullBackup(missingZip, 'password 123', missingStage));
    await assert.rejects(access(missingStage));
    const futureZip = join(dir, 'future.zip');
    await writeFullArchive(futureZip, 'password 123', [{ name: 'database', path: snapshot }, ...entries],
      { schema: SCHEMA_VERSION + 1, app: 'test' });
    const futureStage = join(dir, 'future-stage');
    await assert.rejects(stageFullBackup(futureZip, 'password 123', futureStage), /newer/);
    await assert.rejects(access(futureStage));
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('an older database without account tables stages and migrates normally on open', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-old-stage-'));
  try {
    const path = join(dir, 'old.db');
    const seed = new Store(path);
    seed.chats.create({ id: 'old-chat', title: 'Older chat' }, null);
    seed.close();
    const old = new DatabaseSync(path);
    old.exec('PRAGMA foreign_keys=OFF; DROP TABLE sessions; DROP TABLE users; PRAGMA user_version=21');
    old.close();
    const snapshot = join(dir, 'snapshot');
    snapshotExternalDatabase(path, snapshot);
    const zip = join(dir, 'old.zip');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: snapshot }], { schema: 21, app: 'old' });
    const stage = join(dir, 'stage');
    await stageFullBackup(zip, 'password 123', stage);
    const migrated = new Store(join(stage, 'database'));
    try {
      assert.equal(migrated.schemaVersion(), SCHEMA_VERSION);
      assert.equal(migrated.chats.get('old-chat', null)?.title, 'Older chat');
      assert.equal(migrated.users.count(), 0);
    } finally { migrated.close(); }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a current schema missing its blob inventory is rejected', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-incomplete-schema-'));
  try {
    const path = join(dir, 'bad.db');
    const seed = new Store(path); seed.close();
    const bad = new DatabaseSync(path);
    bad.exec('PRAGMA foreign_keys=OFF; DROP TABLE file_blobs');
    bad.close();
    const snapshot = join(dir, 'snapshot');
    snapshotExternalDatabase(path, snapshot);
    const zip = join(dir, 'bad.zip');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: snapshot }], { schema: SCHEMA_VERSION, app: 'test' });
    const stage = join(dir, 'stage');
    await assert.rejects(stageFullBackup(zip, 'password 123', stage), /missing the file blob table/);
    await assert.rejects(access(stage));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
