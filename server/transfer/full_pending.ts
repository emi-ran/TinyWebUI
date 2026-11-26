import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { configProblems, createConfigSource, writeAtomic, type ConfigOptions } from '../config/config.ts';
import { applyFullRestore, recoverFullRestore, type RestoreTargets } from './full_apply.ts';
import { stageFullBackup } from './full_stage.ts';

const FOLDER = '.tinywebui-pending-restore';
interface Pending {
  version: 1;
  phase: 'preparing' | 'ready' | 'applying' | 'done' | 'interrupted';
  date: string;
  /** Absent in pending state written before the option existed, which always carry their files. */
  includesFiles?: boolean;
  targets: RestoreTargets;
}

const folder = (targets: RestoreTargets) => join(resolve(targets.dataDir), FOLDER);
const metaPath = (targets: RestoreTargets) => join(folder(targets), 'pending.json');
const stagePath = (targets: RestoreTargets) => join(folder(targets), 'stage');
const keys: (keyof RestoreTargets)[] = ['dataDir', 'database', 'config', 'secrets', 'mcp', 'files', 'mcpData'];
function readPending(targets: RestoreTargets): Pending | null {
  const dir = folder(targets);
  if (!existsSync(dir)) return null;
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw new Error('Invalid pending restore directory');
  if (!existsSync(metaPath(targets))) throw new Error('Incomplete pending restore; cancel it before retrying');
  const raw: unknown = JSON.parse(readFileSync(metaPath(targets), 'utf8'));
  if (!raw || typeof raw !== 'object') throw new Error('Invalid pending restore');
  const pending = raw as Pending;
  if (pending.version !== 1 || !['preparing', 'ready', 'applying', 'done', 'interrupted'].includes(pending.phase)
    || typeof pending.date !== 'string' || !pending.targets
    || (pending.includesFiles !== undefined && typeof pending.includesFiles !== 'boolean')
    || keys.some(key => typeof pending.targets[key] !== 'string' || resolve(pending.targets[key]) !== resolve(targets[key]))) {
    throw new Error('Pending restore paths do not match this installation');
  }
  return pending;
}

/** Recover the locally recorded target paths before reading a possibly mid-swap config. */
export function pendingRestoreTargets(dataDir: string): RestoreTargets | null {
  const path = join(resolve(dataDir), FOLDER, 'pending.json');
  if (!existsSync(path)) return null;
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!value || typeof value !== 'object' || !('targets' in value) || !value.targets || typeof value.targets !== 'object') {
    throw new Error('Invalid pending restore');
  }
  const targets = value.targets as RestoreTargets;
  if (keys.some(key => typeof targets[key] !== 'string') || resolve(targets.dataDir) !== resolve(dataDir)) {
    throw new Error('Invalid pending restore paths');
  }
  readPending(targets);
  return targets;
}

/** A crash between reserving the directory and publishing its marker touched no live data. */
export function cleanIncompleteRestore(dataDir: string): boolean {
  const dir = join(resolve(dataDir), FOLDER), path = join(dir, 'pending.json');
  if (!existsSync(dir) || existsSync(path)) return false;
  if (!lstatSync(dir).isDirectory() || lstatSync(dir).isSymbolicLink()) throw new Error('Invalid pending restore directory');
  const entries = readdirSync(dir);
  if (entries.some(name => !/^pending\.json\.\d+\.tmp$/.test(name))) {
    throw new Error('Incomplete restore directory contains unrecognised files');
  }
  rmSync(dir, { recursive: true });
  return true;
}
const save = (targets: RestoreTargets, pending: Pending) => writeAtomic(metaPath(targets), JSON.stringify(pending));

/** The pending directory is reserved before reading the archive, preventing competing restores. */
export async function queueFullRestore(archive: string, password: string, targets: RestoreTargets,
  validation: { options?: ConfigOptions; host?: string } = {}): Promise<{ date: string; includesFiles: boolean }> {
  const dir = folder(targets);
  mkdirSync(resolve(targets.dataDir), { recursive: true, mode: 0o700 });
  try { mkdirSync(dir, { mode: 0o700 }); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('A restore is already pending');
    throw err;
  }
  try {
    save(targets, { version: 1, phase: 'preparing', date: '', targets });
    const manifest = await stageFullBackup(archive, password, stagePath(targets));
    // The destination keeps its own path setting, including a relative path.
    const configPath = join(stagePath(targets), 'config');
    let cfg: unknown = {};
    if (existsSync(configPath)) {
      if (lstatSync(configPath).size > 16 * 1024 * 1024) throw new Error('Backup config exceeds 16 MiB');
      cfg = JSON.parse(readFileSync(configPath, 'utf8'));
    }
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('Invalid backup config');
    let targetConfig: unknown = {};
    if (existsSync(targets.config)) targetConfig = JSON.parse(readFileSync(targets.config, 'utf8'));
    if (!targetConfig || typeof targetConfig !== 'object' || Array.isArray(targetConfig)) throw new Error('Invalid target config');
    if (Object.hasOwn(targetConfig, 'dbPath')) (cfg as Record<string, unknown>).dbPath = (targetConfig as Record<string, unknown>).dbPath;
    else delete (cfg as Record<string, unknown>).dbPath;
    writeAtomic(configPath, JSON.stringify(cfg, null, 2) + '\n');
    for (const name of ['secrets', 'mcp']) {
      const path = join(stagePath(targets), name);
      if (!existsSync(path)) continue;
      if (lstatSync(path).size > 16 * 1024 * 1024) throw new Error('Backup ' + name + ' exceeds 16 MiB');
      const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid backup ' + name);
    }
    try {
      const stage = stagePath(targets);
      const source = createConfigSource({ ...validation.options, configFile: join(stage, 'config'),
        secretsFile: join(stage, 'secrets'), mcpFile: join(stage, 'mcp') });
      const cfg = source.load({ persistSecret: false });
      if (configProblems(cfg).length) throw new Error('config');
      if (cfg.authMode === 'local' && validation.host && !['127.0.0.1', '::1', 'localhost'].includes(validation.host)) {
        throw new Error('local mode cannot bind to this host');
      }
      // A bad MCP entry is not checked: startup leaves that one server unconnected and carries on.
    } catch (err) {
      if (err instanceof Error && err.message === 'local mode cannot bind to this host') {
        throw new Error('Backup configuration would not start: local mode requires a loopback host');
      }
      throw new Error('Backup configuration would prevent TinyWebUI from starting');
    }
    const includesFiles = manifest.includesFiles !== false;
    save(targets, { version: 1, phase: 'ready', date: manifest.date, includesFiles, targets });
    return { date: manifest.date, includesFiles };
  } catch (err) { rmSync(dir, { recursive: true, force: true }); throw err; }
}

export function pendingFullRestore(targets: RestoreTargets): { phase: Pending['phase']; date: string; includesFiles: boolean } | null {
  const pending = readPending(targets);
  return pending ? { phase: pending.phase, date: pending.date, includesFiles: pending.includesFiles !== false } : null;
}

/** Cancel only a ready/interrupted stage. Never discard an active recovery journal. */
export function cancelFullRestore(targets: RestoreTargets): boolean {
  const pending = readPending(targets);
  if (!pending) return false;
  if (pending.phase === 'preparing' || pending.phase === 'applying' || pending.phase === 'done' || existsSync(join(stagePath(targets), '.restore-journal.json'))) {
    throw new Error('Restore recovery must finish before cancellation');
  }
  rmSync(folder(targets), { recursive: true, force: true });
  return true;
}

/** Called before opening the database; an interrupted operation is rolled back, never retried silently. */
export function applyPendingFullRestore(targets: RestoreTargets): 'none' | 'applied' | 'interrupted' {
  const pending = readPending(targets);
  if (!pending) return 'none';
  if (pending.phase === 'preparing') {
    rmSync(folder(targets), { recursive: true, force: true });
    return 'none';
  }
  const stage = stagePath(targets), journal = join(stage, '.restore-journal.json');
  if (pending.phase === 'applying' || pending.phase === 'done') {
    let committed = pending.phase === 'done';
    if (existsSync(journal)) {
      const record: unknown = JSON.parse(readFileSync(journal, 'utf8'));
      committed ||= Boolean(record && typeof record === 'object' && 'phase' in record && record.phase === 'committed');
      recoverFullRestore(stage, targets);
    }
    if (committed) { rmSync(folder(targets), { recursive: true, force: true }); return 'applied'; }
    pending.phase = 'interrupted'; save(targets, pending);
    return 'interrupted';
  }
  if (pending.phase === 'interrupted') return 'interrupted';
  pending.phase = 'applying'; save(targets, pending);
  try {
    applyFullRestore(stage, targets, undefined, () => { pending.phase = 'done'; save(targets, pending); });
    rmSync(folder(targets), { recursive: true, force: true });
    return 'applied';
  } catch (err) {
    // If recovery itself failed, its journal and applying marker must remain.
    if (!existsSync(journal)) { pending.phase = 'interrupted'; save(targets, pending); }
    throw err;
  }
}
