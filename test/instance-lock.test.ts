import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { lockDatabaseInstance } from '../server/store/instance_lock.ts';

test('a second instance refuses an active database lock and shutdown releases it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-instance-lock-'));
  try {
    const db = join(dir, 'db'), release = lockDatabaseInstance(db);
    assert.throws(() => lockDatabaseInstance(db), /in use/);
    release();
    const second = lockDatabaseInstance(db); second();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a killed process releases its SQLite lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-instance-lock-'));
  try {
    const db = join(dir, 'db');
    const url = pathToFileURL(join(process.cwd(), 'server', 'store', 'instance_lock.ts')).href;
    const script = 'import { lockDatabaseInstance } from ' + JSON.stringify(url) + '; lockDatabaseInstance(process.argv[1]); console.log("ready"); setInterval(() => {}, 1000);';
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, db], { stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.once('data', () => resolve());
      child.once('error', reject);
      child.once('exit', code => reject(new Error('lock holder exited early: ' + code)));
    });
    assert.throws(() => lockDatabaseInstance(db), /in use/);
    child.kill('SIGKILL');
    await new Promise<void>(resolve => child.once('exit', () => resolve()));
    const release = lockDatabaseInstance(db);
    release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
