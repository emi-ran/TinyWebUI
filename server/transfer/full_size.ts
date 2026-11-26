import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FullBackupInfo } from '../../shared/api.ts';

export interface FullBackupSizePaths {
  database: string;
  config: string | null;
  secrets: string | null;
  mcp: string | null;
  mcpData: string;
  files: string;
}

/** Size of a regular file, or 0 when it is absent; a link or folder where a file belongs is an error. */
async function fileBytes(path: string): Promise<number> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) throw new Error('Backup source is not a regular file');
    return info.size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
}

/** The model folders are downloadable and rebuilt, so a backup leaves them out (the same rule as full_create.ts). */
async function mcpBytes(directory: string, relative: string): Promise<number> {
  let children;
  try { children = await readdir(directory, { withFileTypes: true }); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0; throw err; }
  let total = 0;
  for (const child of children) {
    const path = join(directory, child.name);
    if (child.isDirectory()) {
      if ((relative === 'tinycontext' || relative === 'tinysearch') && child.name === 'models') continue;
      total += await mcpBytes(path, relative ? relative + '/' + child.name : child.name);
    } else if (child.isFile()) total += (await lstat(path)).size;
  }
  return total;
}

/**
 * What a full backup would carry, from stat calls only: no hashing and no database snapshot, so it is cheap enough
 * to ask for whenever the Data panel opens. Local files are counted by the names the backup would take them under.
 */
export async function fullBackupInfo(paths: FullBackupSizePaths): Promise<FullBackupInfo> {
  let fileCount = 0, fileBytesTotal = 0;
  let names: string[] = [];
  try { names = await readdir(paths.files); }
  catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err; }
  for (const name of names) {
    if (!/^[a-f0-9]{64}$/.test(name)) continue;
    const info = await lstat(join(paths.files, name));
    if (!info.isFile()) continue;
    fileCount++; fileBytesTotal += info.size;
  }
  const database = paths.database === ':memory:' ? 0
    : (await fileBytes(paths.database)) + (await fileBytes(paths.database + '-wal'));
  const other = database + (paths.config ? await fileBytes(paths.config) : 0)
    + (paths.secrets ? await fileBytes(paths.secrets) : 0) + (paths.mcp ? await fileBytes(paths.mcp) : 0)
    + await mcpBytes(paths.mcpData, '');
  return { fileCount, fileBytes: fileBytesTotal, otherBytes: other };
}
