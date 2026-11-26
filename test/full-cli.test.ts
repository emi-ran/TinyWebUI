import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Store } from '../server/store/index.ts';
import { start } from '../server/server.ts';
import { backupPassword } from '../server/cli.ts';

const exec = promisify(execFile);
test('interactive backup asks twice and rejects a mismatch; environment input is read once', async () => {
  const answers = ['password 123', 'different password'];
  const prompts: string[] = [];
  await assert.rejects(backupPassword(true, async label => { prompts.push(label); return answers.shift()!; }, null), /do not match/);
  assert.equal(prompts.length, 2);
  assert.equal(await backupPassword(true, async () => { throw new Error('unexpected prompt'); }, 'password 123'), 'password 123');
});
test('CLI backup and restore move a database and refuse a running server', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tinywebui-full-cli-'));
  try {
    const source = join(root, 'source'), target = join(root, 'target');
    await mkdir(source); await mkdir(target);
    const sourceConfig = join(source, 'config.json'), targetConfig = join(target, 'config.json');
    await writeFile(sourceConfig, '{"authMode":"local"}'); await writeFile(targetConfig, '{"authMode":"local"}');
    await writeFile(join(source, 'mcp.json'), '{"mcpServers":{}}');
    const sourceDb = join(source, 'db'), targetDb = join(target, 'db');
    const s = new Store(sourceDb);
    s.chats.create({ id: 'from-source', title: 'From source' }, null); s.close();
    const old = new Store(targetDb);
    old.chats.create({ id: 'old-target', title: 'Old target' }, null); old.close();
    const zip = join(root, 'backup.zip'), cli = join(process.cwd(), 'bin', 'tinywebui.ts');
    const env = (config: string, db: string, dir: string) => ({ ...process.env, TINYWEBUI_CONFIG: config,
      TINYWEBUI_DB: db, TINYWEBUI_FILES_DIR: join(dir, 'files'), TINYWEBUI_BACKUP_PASSWORD: 'password 123' });
    const made = await exec(process.execPath, [cli, 'backup', zip], { env: env(sourceConfig, sourceDb, source) });
    assert.doesNotMatch(made.stdout + made.stderr, /password 123/);
    const server = await start({ port: 0, configFile: targetConfig, dbPath: targetDb, watch: false });
    try {
      await assert.rejects(exec(process.execPath, [cli, 'restore', zip], { env: env(targetConfig, targetDb, target) }), /in use/);
    } finally { await server.shutdown(); }
    const result = await exec(process.execPath, [cli, 'restore', zip], { env: env(targetConfig, targetDb, target) });
    assert.doesNotMatch(result.stdout + result.stderr, /password 123/);
    const restored = new Store(targetDb);
    try {
      assert.equal(restored.chats.get('from-source', null)?.title, 'From source');
      assert.equal(restored.chats.get('old-target', null), null);
    } finally { restored.close(); }
    assert.ok((await readdir(target)).some(name => name.startsWith('pre-restore-')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
