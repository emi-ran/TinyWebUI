import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { createLibrary } from '../server/files/library.ts';
import { KEPT_BLOBS } from '../server/files/kept_blobs.ts';
import { createFullBackup } from '../server/transfer/full_create.ts';
import { writeFullArchive } from '../server/transfer/full_archive.ts';
import { FILES_EXCLUDED_MARK, stageFullBackup } from '../server/transfer/full_stage.ts';
import { applyFullRestore, type RestoreTargets } from '../server/transfer/full_apply.ts';
import { fullBackupArgs } from '../server/cli.ts';
import { start } from '../server/server.ts';
import { trustedServer } from './trusted-helpers.js';

const exec = promisify(execFile);
const PASSWORD = 'password 123';
const REMOTE = 'a'.repeat(64), REMOTE_LOCATION = 'https://r2.example/bucket';
const CLOUD = 'c'.repeat(64), CLOUD_LOCATION = 'https://other.example/bucket';
const file = (name: string) => ({ projectId: null, name, mime: 'text/plain', kind: 'text' as const, source: 'upload' as const });

/**
 * A backup made without files, and a target that already holds its own files: a file the backup also has, one
 * only the target has, and an R2 object only the target knows about.
 */
async function scenario(root: string) {
  const sourceDir = join(root, 'source'), targetDir = join(root, 'target');
  await mkdir(sourceDir); await mkdir(targetDir); await mkdir(join(sourceDir, 'mcp'));
  const sourceDb = join(sourceDir, 'live.db'), sourceStore = new Store(sourceDb);
  const sourceLib = createLibrary({ store: sourceStore, dbPath: sourceDb, config: () => DEFAULTS });
  const space = await sourceLib.save(Readable.from(['Space bytes']), file('space.txt'), null);
  const shared = await sourceLib.save(Readable.from(['Shared bytes']), file('shared.txt'), null);
  // Its row is gone but its blob is not: the sort of unreferenced blob a later cleanup removes.
  sourceStore.db.prepare('DELETE FROM files WHERE id = ?').run(shared.id);
  sourceStore.files.add({ projectId: null, name: 'remote.txt', hash: REMOTE, size: 12, mime: 'text/plain', kind: 'text', storage: 'r2', source: 'upload' }, null);
  await writeFile(join(sourceLib.directory(), REMOTE + '.r2'), REMOTE_LOCATION);
  const config = join(sourceDir, 'config.json'), secrets = join(sourceDir, 'secrets.json'), mcp = join(sourceDir, 'mcp.json');
  await writeFile(config, '{}'); await writeFile(secrets, '{}'); await writeFile(mcp, '{"mcpServers":{}}');
  const zip = join(root, 'backup.zip');
  await createFullBackup(zip, PASSWORD, { store: sourceStore, library: sourceLib, app: 'test', includeFiles: false,
    paths: { config, secrets, mcp, mcpData: join(sourceDir, 'mcp') } });
  sourceStore.close();

  const targetDb = join(targetDir, 'live.db'), targetStore = new Store(targetDb);
  const targetLib = createLibrary({ store: targetStore, dbPath: targetDb, config: () => DEFAULTS });
  const mine = await targetLib.save(Readable.from(['Target bytes']), file('mine.txt'), null);
  const same = await targetLib.save(Readable.from(['Shared bytes']), file('shared-here.txt'), null);
  targetStore.files.add({ projectId: null, name: 'cloud.txt', hash: CLOUD, size: 5, mime: 'text/plain', kind: 'text', storage: 'r2', source: 'upload' }, null);
  await writeFile(join(targetLib.directory(), CLOUD + '.r2'), CLOUD_LOCATION);
  targetStore.close();
  const targets: RestoreTargets = { dataDir: targetDir, database: targetDb, config: join(targetDir, 'config.json'),
    secrets: join(targetDir, 'secrets.json'), mcp: join(targetDir, 'mcp.json'), files: targetLib.directory(), mcpData: join(targetDir, 'mcp') };
  const stage = join(root, 'stage');
  const manifest = await stageFullBackup(zip, PASSWORD, stage);
  return { zip, stage, manifest, targets, space, shared, mine, same, files: targetLib.directory(), targetDir };
}

test('a backup without files has no local contents, keeps the R2 markers and says so in its manifest', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const s = await scenario(root);
    assert.equal(s.manifest.includesFiles, false);
    assert.equal(existsSync(join(s.stage, FILES_EXCLUDED_MARK)), true);
    await assert.rejects(readFile(join(s.stage, 'files', s.space.hash)));
    await assert.rejects(readFile(join(s.stage, 'files', s.shared.hash)));
    assert.equal(await readFile(join(s.stage, 'files', REMOTE + '.r2'), 'utf8'), REMOTE_LOCATION);
    const restored = new Store(join(s.stage, 'database'));
    try { assert.deepEqual(restored.files.list(null, null).map(f => f.name).sort(), ['remote.txt', 'space.txt']); }
    finally { restored.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('restoring a backup without files keeps the files already on the target, now and after a cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const s = await scenario(root);
    const previous = applyFullRestore(s.stage, s.targets);
    assert.equal(await readFile(join(s.files, s.mine.hash), 'utf8'), 'Target bytes');
    assert.equal(await readFile(join(s.files, CLOUD + '.r2'), 'utf8'), CLOUD_LOCATION);
    assert.equal(await readFile(join(s.files, REMOTE + '.r2'), 'utf8'), REMOTE_LOCATION);
    assert.equal(await readFile(join(previous, 'files', 'tinywebui-files', s.mine.hash), 'utf8'), 'Target bytes');
    const kept = JSON.parse(await readFile(join(s.files, KEPT_BLOBS), 'utf8')) as string[];
    assert.ok(kept.includes(s.mine.hash) && kept.includes(CLOUD) && kept.includes(REMOTE) && kept.includes(s.same.hash));
    const restored = new Store(s.targets.database);
    const lib = createLibrary({ store: restored, dbPath: s.targets.database, config: () => DEFAULTS });
    try {
      await lib.sweep();
      assert.equal(await readFile(join(s.files, s.same.hash), 'utf8'), 'Shared bytes');
      assert.equal(await readFile(join(s.files, CLOUD + '.r2'), 'utf8'), CLOUD_LOCATION);
      assert.equal(await readFile(join(s.files, s.mine.hash), 'utf8'), 'Target bytes');
      // The restored database names a file this computer never had: opening it is a clear error, not a crash.
      await assert.rejects(lib.open(s.space.hash), /not stored on this computer/);
      // Uploading the same file again puts its bytes back where the restored database expects them.
      const again = await lib.save(Readable.from(['Space bytes']), file('space.txt'), null);
      assert.equal(again.hash, s.space.hash);
      assert.equal(await readFile(join(s.files, s.space.hash), 'utf8'), 'Space bytes');
    } finally { restored.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a second restore without files works on a library that already has a kept list', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const s = await scenario(root);
    applyFullRestore(s.stage, s.targets);
    const again = join(root, 'stage-again');
    await stageFullBackup(s.zip, PASSWORD, again);
    applyFullRestore(again, s.targets);
    assert.equal(await readFile(join(s.files, s.mine.hash), 'utf8'), 'Target bytes');
    const kept = JSON.parse(await readFile(join(s.files, KEPT_BLOBS), 'utf8')) as string[];
    assert.ok(kept.includes(s.mine.hash) && kept.includes(CLOUD));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a rolled-back restore without files leaves the target library exactly as it was', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const s = await scenario(root);
    assert.throws(() => applyFullRestore(s.stage, s.targets, kind => { if (kind === 'files') throw new Error('stopped'); }), /stopped/);
    assert.equal(await readFile(join(s.files, s.mine.hash), 'utf8'), 'Target bytes');
    assert.equal(await readFile(join(s.files, CLOUD + '.r2'), 'utf8'), CLOUD_LOCATION);
    assert.equal(existsSync(join(s.files, REMOTE + '.r2')), false);
    assert.equal(existsSync(join(s.files, KEPT_BLOBS)), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a manifest without the field restores as before, with its files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const dbPath = join(root, 'old.db'), store = new Store(dbPath);
    const lib = createLibrary({ store, dbPath, config: () => DEFAULTS });
    const saved = await lib.save(Readable.from(['Old bytes']), file('old.txt'), null);
    store.close();
    const zip = join(root, 'old.zip');
    // No includesFiles at all: the shape every backup made before the option had.
    await writeFullArchive(zip, PASSWORD, [{ name: 'database', path: dbPath }, { name: 'files/' + saved.hash, path: join(lib.directory(), saved.hash) }],
      { schema: SCHEMA_VERSION, app: 'test' });
    const stage = join(root, 'stage');
    const manifest = await stageFullBackup(zip, PASSWORD, stage);
    assert.equal(manifest.includesFiles, undefined);
    assert.equal(existsSync(join(stage, FILES_EXCLUDED_MARK)), false);
    assert.equal(await readFile(join(stage, 'files', saved.hash), 'utf8'), 'Old bytes');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a manifest whose includesFiles is not a boolean is rejected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-'));
  try {
    const dbPath = join(root, 'db.db'), store = new Store(dbPath); store.close();
    const zip = join(root, 'bad.zip');
    await writeFullArchive(zip, PASSWORD, [{ name: 'database', path: dbPath }],
      { schema: SCHEMA_VERSION, app: 'test', includesFiles: 'no' as unknown as boolean });
    await assert.rejects(stageFullBackup(zip, PASSWORD, join(root, 'stage')), /Unsupported backup manifest/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the CLI accepts --no-files for backup only', () => {
  assert.deepEqual(fullBackupArgs(['out.zip', '--no-files'], 'backup'), { file: join(process.cwd(), 'out.zip'), includeFiles: false });
  assert.deepEqual(fullBackupArgs(['out.zip'], 'backup'), { file: join(process.cwd(), 'out.zip'), includeFiles: true });
  assert.deepEqual(fullBackupArgs(['out.zip', '--config', 'c.json', '--no-files'], 'backup'), { file: join(process.cwd(), 'out.zip'), includeFiles: false });
  assert.throws(() => fullBackupArgs(['in.zip', '--no-files'], 'restore'), /Only a ZIP path/);
  assert.throws(() => fullBackupArgs(['--no-files'], 'backup'), /usage/);
});

test('CLI backup --no-files and restore report a backup without files, and keep the target files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-cli-'));
  try {
    const source = join(root, 'source'), target = join(root, 'target');
    await mkdir(source); await mkdir(target); await mkdir(join(source, 'files')); await mkdir(join(target, 'files'));
    const sourceConfig = join(source, 'config.json'), targetConfig = join(target, 'config.json');
    await writeFile(sourceConfig, '{"authMode":"local"}'); await writeFile(targetConfig, '{"authMode":"local"}');
    await writeFile(join(source, 'mcp.json'), '{"mcpServers":{}}'); await writeFile(join(target, 'mcp.json'), '{"mcpServers":{}}');
    await writeFile(join(source, 'files', REMOTE), 'source bytes');
    await writeFile(join(target, 'files', CLOUD), 'target bytes');
    const sourceDb = join(source, 'db'), targetDb = join(target, 'db');
    new Store(sourceDb).close(); new Store(targetDb).close();
    const zip = join(root, 'backup.zip'), cli = join(process.cwd(), 'bin', 'tinywebui.ts');
    const env = (config: string, db: string, dir: string) => ({ ...process.env, TINYWEBUI_CONFIG: config,
      TINYWEBUI_DB: db, TINYWEBUI_FILES_DIR: join(dir, 'files'), TINYWEBUI_BACKUP_PASSWORD: PASSWORD });
    await exec(process.execPath, [cli, 'backup', zip, '--no-files'], { env: env(sourceConfig, sourceDb, source) });
    const stage = join(root, 'stage');
    assert.equal((await stageFullBackup(zip, PASSWORD, stage)).includesFiles, false);
    assert.equal(existsSync(join(stage, 'files', REMOTE)), false);
    const result = await exec(process.execPath, [cli, 'restore', zip], { env: env(targetConfig, targetDb, target) });
    assert.match(result.stdout, /This backup has no files\. The files on this installation are kept\./);
    assert.equal(await readFile(join(target, 'files', CLOUD), 'utf8'), 'target bytes');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('local admin sees the size of a full backup and can make one without files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-nofiles-route-'));
  const configFile = join(dir, 'config.json');
  await writeFile(configFile, '{}');
  await writeFile(join(dir, 'mcp.json'), '{"mcpServers":{}}');
  const options = { port: 0, configFile, dbPath: join(dir, 'db'), watch: false, config: { authMode: 'local' as const } };
  const srv = await start(options);
  try {
    const address = srv.address();
    if (!address || typeof address === 'string') throw new Error('server has no TCP address');
    const base = 'http://127.0.0.1:' + address.port;
    const files = join(dir, 'tinywebui-files');
    await mkdir(files, { recursive: true });
    await writeFile(join(files, 'b'.repeat(64)), '0123456789');
    await writeFile(join(files, 'c'.repeat(64) + '.r2'), 'https://r2.example/bucket');
    const info = await fetch(base + '/api/full-backup').then(res => res.json()) as { fileCount: number; fileBytes: number; otherBytes: number };
    assert.equal(info.fileCount, 1);
    assert.equal(info.fileBytes, 10);
    assert.ok((await stat(join(dir, 'db'))).size > 0 && info.otherBytes > 0);
    const wrong = await fetch(base + '/api/full-backup', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: 'password 123', includeFiles: 'no' }) });
    assert.equal(wrong.status, 400);
    const response = await fetch(base + '/api/full-backup', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: PASSWORD, includeFiles: false }) });
    assert.equal(response.status, 200);
    const zip = join(dir, 'download.zip');
    await writeFile(zip, Buffer.from(await response.arrayBuffer()));
    const stage = join(dir, 'stage');
    assert.equal((await stageFullBackup(zip, PASSWORD, stage)).includesFiles, false);
    assert.equal(existsSync(join(stage, 'files', 'b'.repeat(64))), false);
    assert.equal(readFileSync(join(stage, 'files', 'c'.repeat(64) + '.r2'), 'utf8'), 'https://r2.example/bucket');
  } finally { await srv.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('the size and the page that reads it are admin only', async () => {
  const t = await trustedServer({ access: { roles: { user: { features: ['chat', 'settings'], models: '*' } } } });
  try {
    const response = await t.as({ id: 'ordinary' })('/api/full-backup');
    assert.equal(response.status, 403);
  } finally { await t.srv.shutdown(); await rm(t.dir, { recursive: true, force: true }); }
});
