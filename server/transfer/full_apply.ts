import { randomBytes } from 'node:crypto';
import { chmodSync, constants, copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeAtomic } from '../config/config.ts';
import { KEPT_BLOBS } from '../files/kept_blobs.ts';
import { FILES_EXCLUDED_MARK } from './full_stage.ts';

/** These paths come from the target installation, never from the archive. */
export interface RestoreTargets {
  dataDir: string;
  database: string;
  config: string;
  secrets: string;
  mcp: string;
  files: string;
  mcpData: string;
}
type Kind = 'database' | 'wal' | 'shm' | 'journal' | 'config' | 'secrets' | 'mcp' | 'files' | 'mcpData';
interface Item { kind: Kind; path: string; existed: boolean; hasNext: boolean }
interface Journal { version: 1; id: string; phase: 'preparing' | 'applying' | 'committed'; backup: string; items: Item[] }

const journalPath = (staging: string) => join(staging, '.restore-journal.json');
const scratch = (item: Item, id: string, suffix: 'old' | 'new') => item.path + '.tinywebui-restore-' + id + '.' + suffix;
function present(path: string): boolean {
  try { lstatSync(path); return true; }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false; throw err; }
}

function targetsOf(targets: RestoreTargets, staging: string): { kind: Kind; path: string; source: string | null; directory: boolean }[] {
  const db = resolve(targets.database);
  const entries: { kind: Kind; path: string; source: string | null; directory: boolean }[] = [
    { kind: 'database', path: db, source: join(staging, 'database'), directory: false },
    { kind: 'wal', path: db + '-wal', source: null, directory: false },
    { kind: 'shm', path: db + '-shm', source: null, directory: false },
    { kind: 'journal', path: db + '-journal', source: null, directory: false },
    { kind: 'config', path: resolve(targets.config), source: join(staging, 'config'), directory: false },
    { kind: 'secrets', path: resolve(targets.secrets), source: join(staging, 'secrets'), directory: false },
    { kind: 'mcp', path: resolve(targets.mcp), source: join(staging, 'mcp'), directory: false },
    { kind: 'files', path: resolve(targets.files), source: join(staging, 'files'), directory: true },
    { kind: 'mcpData', path: resolve(targets.mcpData), source: join(staging, 'mcp-data'), directory: true }
  ];
  const nested = (a: string, b: string) => {
    const r = relative(a, b);
    return r === '' || (!r.startsWith('..' + sep) && r !== '..' && !isAbsolute(r));
  };
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i].path;
    if (a === dirname(a) || nested(a, resolve(staging)) || (entries[i].directory && nested(a, resolve(targets.dataDir)))) {
      throw new Error('Unsafe restore target');
    }
    for (let j = 0; j < i; j++) {
      const b = entries[j].path;
      if (nested(a, b) || nested(b, a)) throw new Error('Restore target paths overlap');
    }
  }
  return entries;
}

function safeTree(path: string): void {
  const info = lstatSync(path);
  if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory())) throw new Error('Restore encountered a link or unsupported file');
  if (info.isDirectory()) for (const name of readdirSync(path)) safeTree(join(path, name));
}
function copyTree(source: string, dest: string): void {
  safeTree(source);
  if (lstatSync(source).isDirectory()) cpSync(source, dest, { recursive: true, force: false, errorOnExist: true });
  else copyFileSync(source, dest, 1);
}
function linkTree(source: string, dest: string): void {
  if (lstatSync(source).isDirectory()) { copyTree(source, dest); return; }
  try { linkSync(source, dest); }
  catch { copyFileSync(source, dest, constants.COPYFILE_EXCL); }
}
/**
 * A restore without files replaces the library folder with a new one holding hard links to every file already
 * here (copies where links are impossible), so the swap and its later cleanup cannot remove a file. The backup's
 * R2 markers are added where missing, and every hash here is listed as kept for the library's sweep.
 */
function keepLibrary(current: string, next: string, staged: string): void {
  mkdirSync(next, { mode: 0o700 });
  if (present(current)) {
    safeTree(current);
    // An earlier list is not carried over: the one written below names every file here again.
    for (const name of readdirSync(current)) if (name !== KEPT_BLOBS) linkTree(join(current, name), join(next, name));
  }
  if (present(staged)) {
    for (const name of readdirSync(staged)) {
      if (!/^[a-f0-9]{64}\.r2$/.test(name) || present(join(next, name))) continue;
      copyFileSync(join(staged, name), join(next, name), constants.COPYFILE_EXCL);
    }
  }
  const hashes = new Set<string>();
  for (const name of readdirSync(next)) {
    const match = /^([a-f0-9]{64})(?:\.r2)?$/.exec(name);
    if (match) hashes.add(match[1]);
  }
  writeFileSync(join(next, KEPT_BLOBS), JSON.stringify([...hashes]), { mode: 0o600, flag: 'wx' });
}
function saveJournal(staging: string, journal: Journal): void {
  writeAtomic(journalPath(staging), JSON.stringify(journal));
}
function readJournal(staging: string, targets: RestoreTargets): Journal {
  const value: unknown = JSON.parse(readFileSync(journalPath(staging), 'utf8'));
  if (!value || typeof value !== 'object') throw new Error('Invalid restore journal');
  const j = value as Journal;
  const entries = targetsOf(targets, staging);
  if (j.version !== 1 || !/^[a-f0-9]{32}$/.test(j.id) || !['preparing', 'applying', 'committed'].includes(j.phase)
    || typeof j.backup !== 'string' || dirname(j.backup) !== resolve(targets.dataDir)
    || !/^pre-restore-[0-9T-Z-]+-[A-Za-z0-9]+$/.test(j.backup.slice(dirname(j.backup).length + 1))
    || !Array.isArray(j.items) || j.items.length !== entries.length
    || j.items.some((item, i) => !item || item.kind !== entries[i].kind || item.path !== entries[i].path
      || typeof item.existed !== 'boolean' || typeof item.hasNext !== 'boolean')) throw new Error('Restore journal does not match this installation');
  return j;
}

/** Recover an interrupted apply before opening the target database. */
export function recoverFullRestore(staging: string, targets: RestoreTargets): boolean {
  if (!existsSync(journalPath(staging))) return false;
  const journal = readJournal(staging, targets);
  for (const item of [...journal.items].reverse()) {
    const old = scratch(item, journal.id, 'old'), next = scratch(item, journal.id, 'new');
    if (journal.phase === 'applying') {
      if (present(old)) {
        if (present(item.path)) rmSync(item.path, { recursive: true, force: true });
        renameSync(old, item.path);
      } else if (!item.existed && item.hasNext && !present(next) && present(item.path)) {
        rmSync(item.path, { recursive: true, force: true });
      }
    } else if (journal.phase === 'committed' && present(old)) rmSync(old, { recursive: true, force: true });
    if (present(next)) rmSync(next, { recursive: true, force: true });
  }
  rmSync(journalPath(staging));
  return true;
}

/**
 * Apply only an already authenticated and checked stage, with the server stopped.
 * The journal is written before the first preparation or rename.
 */
export function applyFullRestore(staging: string, targets: RestoreTargets, onSwap?: (kind: Kind) => void,
  onCommitted?: () => void): string {
  if (existsSync(journalPath(staging))) throw new Error('An interrupted restore needs recovery first');
  const entries = targetsOf(targets, staging);
  if (!existsSync(join(staging, 'database'))) throw new Error('Staged database is missing');
  const keepFiles = existsSync(join(staging, FILES_EXCLUDED_MARK));
  mkdirSync(targets.dataDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[.:]/g, '-');
  const backup = mkdtempSync(join(resolve(targets.dataDir), 'pre-restore-' + stamp + '-'));
  if (process.platform !== 'win32') chmodSync(backup, 0o700);
  const journal: Journal = { version: 1, id: randomBytes(16).toString('hex'), phase: 'preparing', backup,
    items: entries.map(entry => ({ kind: entry.kind, path: entry.path, existed: present(entry.path),
      hasNext: entry.directory || Boolean(entry.source && existsSync(entry.source)) })) };
  for (const item of journal.items) {
    if (present(scratch(item, journal.id, 'new')) || present(scratch(item, journal.id, 'old'))) {
      throw new Error('Restore scratch path already exists');
    }
  }
  saveJournal(staging, journal);
  try {
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i], item = journal.items[i], next = scratch(item, journal.id, 'new');
      if (present(next) || present(scratch(item, journal.id, 'old'))) throw new Error('Restore scratch path already exists');
      if (item.existed) {
        const group = item.kind === 'wal' || item.kind === 'shm' || item.kind === 'journal' ? 'database' : item.kind;
        const destination = join(backup, group, basename(item.path));
        mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
        copyTree(item.path, destination);
      }
      mkdirSync(dirname(item.path), { recursive: true, mode: 0o700 });
      if (entry.kind === 'files' && keepFiles) keepLibrary(item.path, next, join(staging, 'files'));
      else if (entry.directory && (!entry.source || !existsSync(entry.source))) mkdirSync(next, { mode: 0o700 });
      else if (entry.source && existsSync(entry.source)) {
        if (['config', 'secrets', 'mcp'].includes(entry.kind)) {
          const info = lstatSync(entry.source);
          if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('Invalid staged settings file');
          writeAtomic(next, readFileSync(entry.source, 'utf8'));
        } else copyTree(entry.source, next);
      }
      if (entry.kind === 'database' && process.platform !== 'win32') chmodSync(next, 0o600);
    }
    journal.phase = 'applying'; saveJournal(staging, journal);
    for (const item of journal.items) {
      if (item.existed) renameSync(item.path, scratch(item, journal.id, 'old'));
      if (item.hasNext) renameSync(scratch(item, journal.id, 'new'), item.path);
      onSwap?.(item.kind);
    }
    journal.phase = 'committed'; saveJournal(staging, journal);
    onCommitted?.();
    recoverFullRestore(staging, targets);
    return backup;
  } catch (err) {
    if (journal.phase === 'committed') throw err;
    try { recoverFullRestore(staging, targets); }
    catch (recoveryError) { throw new AggregateError([err, recoveryError], 'Restore failed; restart is needed to recover'); }
    throw err;
  }
}
