import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { writeFullArchive } from '../server/transfer/full_archive.ts';
import { applyPendingFullRestore, cancelFullRestore, cleanIncompleteRestore, pendingFullRestore, queueFullRestore } from '../server/transfer/full_pending.ts';
import { start } from '../server/server.ts';

test('a verified restore can be cancelled or applied on the next start', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-pending-'));
  try {
    const target = join(root, 'target'); await mkdir(target);
    const targets = { dataDir: target, database: join(target, 'db'), config: join(target, 'config'),
      secrets: join(target, 'secrets'), mcp: join(target, 'mcp.json'),
      files: join(target, 'files'), mcpData: join(target, 'mcp') };
    const source = new Store(join(root, 'source.db'));
    source.chats.create({ id: 'restored', title: 'Restored' }, null);
    const snapshot = join(root, 'snapshot'); source.snapshot(snapshot); source.close();
    const config = join(root, 'source-config');
    await writeFile(config, JSON.stringify({ dbPath: 'some-other-computer.db', model: 'backup-model' }));
    const zip = join(root, 'backup.zip');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: snapshot }, { name: 'config', path: config }],
      { schema: SCHEMA_VERSION, app: 'test' });
    await writeFile(targets.database, 'old database');
    await assert.rejects(queueFullRestore(zip, 'wrong password', targets));
    assert.equal(pendingFullRestore(targets), null);
    await queueFullRestore(zip, 'password 123', targets);
    assert.equal(pendingFullRestore(targets)?.phase, 'ready');
    const stagedConfig = JSON.parse(await readFile(join(target, '.tinywebui-pending-restore', 'stage', 'config'), 'utf8'));
    assert.equal(Object.hasOwn(stagedConfig, 'dbPath'), false);
    assert.equal(await readFile(targets.database, 'utf8'), 'old database');
    assert.equal(cancelFullRestore(targets), true);
    assert.equal(pendingFullRestore(targets), null);
    const badConfig = join(root, 'invalid-config');
    await writeFile(badConfig, JSON.stringify({ authMode: 'invalid' }));
    const invalidZip = join(root, 'invalid.zip');
    await writeFullArchive(invalidZip, 'password 123', [{ name: 'database', path: snapshot }, { name: 'config', path: badConfig }],
      { schema: SCHEMA_VERSION, app: 'test' });
    await assert.rejects(queueFullRestore(invalidZip, 'password 123', targets), /configuration would prevent/);
    const localConfig = join(root, 'local-config');
    await writeFile(localConfig, JSON.stringify({ authMode: 'local' }));
    const localZip = join(root, 'local.zip');
    await writeFullArchive(localZip, 'password 123', [{ name: 'database', path: snapshot }, { name: 'config', path: localConfig }],
      { schema: SCHEMA_VERSION, app: 'test' });
    await assert.rejects(queueFullRestore(localZip, 'password 123', targets, { host: '0.0.0.0' }), /loopback/);
    assert.equal(pendingFullRestore(targets), null);
    assert.equal(await readFile(targets.database, 'utf8'), 'old database');
    await writeFile(targets.config, JSON.stringify({ dbPath: 'db' }));
    await queueFullRestore(zip, 'password 123', targets);
    assert.equal(applyPendingFullRestore(targets), 'applied');
    assert.equal(pendingFullRestore(targets), null);
    const configOut = JSON.parse(await readFile(targets.config, 'utf8'));
    assert.equal(configOut.dbPath, 'db');
    assert.equal(configOut.model, 'backup-model');
    const restored = new Store(targets.database);
    try { assert.equal(restored.chats.get('restored', null)?.title, 'Restored'); }
    finally { restored.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('startup continues with previous data after a failed restore rolls back', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-restore-failure-'));
  const previousFiles = process.env.TINYWEBUI_FILES_DIR;
  try {
    const config = join(root, 'config.json'), database = join(root, 'db'), files = join(root, 'mcp');
    await writeFile(config, '{"authMode":"local"}');
    const old = new Store(database); old.chats.create({ id: 'old', title: 'Previous data' }, null); old.close();
    const incoming = new Store(join(root, 'incoming'));
    incoming.chats.create({ id: 'new', title: 'Incoming data' }, null);
    const snapshot = join(root, 'snapshot'); incoming.snapshot(snapshot); incoming.close();
    const zip = join(root, 'backup.zip');
    await writeFullArchive(zip, 'password 123', [{ name: 'database', path: snapshot }, { name: 'config', path: config }],
      { schema: SCHEMA_VERSION, app: 'test' });
    process.env.TINYWEBUI_FILES_DIR = files;
    const targets = { dataDir: root, database, config, secrets: join(root, 'tinywebui.secrets.json'),
      mcp: join(root, 'mcp.json'), files, mcpData: files };
    await queueFullRestore(zip, 'password 123', targets);
    const server = await start({ port: 0, configFile: config, dbPath: database, watch: false });
    try {
      assert.equal(pendingFullRestore(targets)?.phase, 'interrupted');
      const verify = new Store(database);
      try { assert.equal(verify.chats.get('old', null)?.title, 'Previous data'); }
      finally { verify.close(); }
    } finally { await server.shutdown(); }
  } finally {
    if (previousFiles === undefined) delete process.env.TINYWEBUI_FILES_DIR;
    else process.env.TINYWEBUI_FILES_DIR = previousFiles;
    await rm(root, { recursive: true, force: true });
  }
});

test('incomplete reservation is cleaned without deleting unrecognised content', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-incomplete-'));
  const pending = join(dir, '.tinywebui-pending-restore');
  try {
    await mkdir(pending);
    await writeFile(join(pending, 'pending.json.123.tmp'), '{}');
    assert.equal(cleanIncompleteRestore(dir), true);
    await mkdir(pending);
    await writeFile(join(pending, 'do-not-remove'), 'keep');
    assert.throws(() => cleanIncompleteRestore(dir), /unrecognised/);
    assert.equal(await readFile(join(pending, 'do-not-remove'), 'utf8'), 'keep');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
