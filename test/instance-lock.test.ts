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
    // The holder keeps `release` reachable, as the server does: once it is
    // garbage the connection can be collected, and the lock goes with it.
    const script = 'import { lockDatabaseInstance } from ' + JSON.stringify(url) + '; const release = lockDatabaseInstance(process.argv[1]); console.log("ready"); setInterval(() => release, 1000);';
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, db], { stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', () => resolve());
        child.once('error', reject);
        child.once('exit', code => reject(new Error('lock holder exited early: ' + code)));
      });
      assert.throws(() => lockDatabaseInstance(db), /in use/);
    } finally {
      // A failed check must not leave the holder running and the test hanging.
      child.kill('SIGKILL');
      await exited;
    }
    const release = lockDatabaseInstance(db);
    release();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
