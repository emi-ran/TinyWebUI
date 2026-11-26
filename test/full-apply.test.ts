import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { applyFullRestore, recoverFullRestore, type RestoreTargets } from '../server/transfer/full_apply.ts';

function setup(dir: string): { stage: string; targets: RestoreTargets } {
  const stage = join(dir, 'stage'), dataDir = join(dir, 'target');
  mkdirSync(stage); mkdirSync(dataDir);
  const targets = { dataDir, database: join(dataDir, 'db'), config: join(dataDir, 'config'),
    secrets: join(dataDir, 'secrets'), mcp: join(dataDir, 'mcp.json'),
    files: join(dataDir, 'files'), mcpData: join(dataDir, 'mcp') };
  mkdirSync(targets.files); mkdirSync(targets.mcpData);
  writeFileSync(targets.database, 'old database'); writeFileSync(targets.database + '-wal', 'old wal');
  writeFileSync(targets.database + '-journal', 'old journal');
  writeFileSync(targets.config, 'old config'); writeFileSync(join(targets.files, 'old'), 'old file');
  writeFileSync(join(stage, 'database'), 'new database'); writeFileSync(join(stage, 'config'), 'new config');
  mkdirSync(join(stage, 'files')); writeFileSync(join(stage, 'files', 'new'), 'new file');
  return { stage, targets };
}

test('apply preserves previous data and replaces absent as well as present files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-apply-'));
  try {
    const { stage, targets } = setup(dir), backup = applyFullRestore(stage, targets);
    assert.equal(readFileSync(targets.database, 'utf8'), 'new database');
    assert.equal(readFileSync(targets.config, 'utf8'), 'new config');
    assert.equal(readFileSync(join(targets.files, 'new'), 'utf8'), 'new file');
    assert.equal(existsSync(targets.database + '-wal'), false);
    assert.equal(existsSync(targets.database + '-journal'), false);
    assert.equal(readFileSync(join(backup, 'database', 'db'), 'utf8'), 'old database');
    assert.equal(readFileSync(join(backup, 'database', 'db-wal'), 'utf8'), 'old wal');
    assert.equal(readFileSync(join(backup, 'database', 'db-journal'), 'utf8'), 'old journal');
    assert.equal(readFileSync(join(backup, 'files', 'files', 'old'), 'utf8'), 'old file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failed swap rolls all previous targets back', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-apply-'));
  try {
    const { stage, targets } = setup(dir);
    assert.throws(() => applyFullRestore(stage, targets, kind => { if (kind === 'config') throw new Error('locked'); }), /locked/);
    assert.equal(readFileSync(targets.database, 'utf8'), 'old database');
    assert.equal(readFileSync(targets.database + '-wal', 'utf8'), 'old wal');
    assert.equal(readFileSync(targets.database + '-journal', 'utf8'), 'old journal');
    assert.equal(readFileSync(targets.config, 'utf8'), 'old config');
    assert.equal(readFileSync(join(targets.files, 'old'), 'utf8'), 'old file');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the next process rolls back a crash during a swap', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-apply-'));
  try {
    const { stage, targets } = setup(dir);
    const moduleUrl = pathToFileURL(join(process.cwd(), 'server', 'transfer', 'full_apply.ts')).href;
    const code = 'import { applyFullRestore } from ' + JSON.stringify(moduleUrl) + ';' +
      'applyFullRestore(JSON.parse(process.argv[1]), JSON.parse(process.argv[2]), () => process.exit(23));';
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code, JSON.stringify(stage), JSON.stringify(targets)]);
    assert.equal(child.status, 23, child.stderr.toString());
    assert.equal(recoverFullRestore(stage, targets), true);
    assert.equal(readFileSync(targets.database, 'utf8'), 'old database');
    assert.equal(readFileSync(targets.database + '-wal', 'utf8'), 'old wal');
    assert.equal(readFileSync(targets.config, 'utf8'), 'old config');
    assert.equal(recoverFullRestore(stage, targets), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a dangling target symlink is not replaced or removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-apply-'));
  try {
    const { stage, targets } = setup(dir);
    symlinkSync(join(dir, 'missing'), targets.secrets, process.platform === 'win32' ? 'junction' : 'file');
    assert.throws(() => applyFullRestore(stage, targets), /link or unsupported/);
    assert.equal(lstatSync(targets.secrets).isSymbolicLink(), true);
    assert.equal(readFileSync(targets.database, 'utf8'), 'old database');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
