/*
 * Export and import: one chat as Markdown or a backup file, everything of a
 * person's as one backup file, and a backup file back in (transfer/backup.ts
 * has the format and its rules).
 */
import { json, readJson, BACKUP_LIMIT, HttpError } from '../http.ts';
import { customizeFor } from '../access/policy.ts';
import { CORPUS } from '../store/index.ts';
import { FEATURE } from '../../shared/features.ts';
import { APP_NAME } from '../../shared/brand.ts';
import { BackupError, buildBackup, importBackup } from '../transfer/backup.ts';
import { chatMarkdown } from '../transfer/markdown.ts';
import { builtInIds, THEME_ID } from './themes.ts';
import { logger } from '../log.ts';
import { audit } from '../audit.ts';
import { actor } from '../access/auth_gate.ts';
import { createFullBackup } from '../transfer/full_create.ts';
import { fullBackupInfo } from '../transfer/full_size.ts';
import { cancelFullRestore, pendingFullRestore, queueFullRestore } from '../transfer/full_pending.ts';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ServerResponse } from 'node:http';
import type { SignedIn } from '../access/auth_gate.ts';
import type { Route, RouteDeps } from './types.ts';
import type { FullBackupInfo, FullRestoreCancelled, FullRestoreQueued, FullRestoreStatus, ImportReply } from '../../shared/api.ts';
import type { IncomingMessage } from 'node:http';
import type { RestoreTargets } from '../transfer/full_apply.ts';

const log = logger('transfer');

/** A name a file system takes: the title's words, never a path. */
const fileName = (title: string) => title.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').slice(0, 60).toLowerCase() || 'chat';
const today = () => new Date().toISOString().slice(0, 10);

/** Sent as a file to save, not a page to show; the name in both forms so a non-ASCII title survives. */
function download(res: ServerResponse, name: string, type: string, body: string) {
  res.writeHead(200, {
    'content-type': type,
    'content-length': Buffer.byteLength(body),
    'content-disposition': `attachment; filename="${name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    'cache-control': 'no-store'
  });
  res.end(body);
}

/** Four-byte password length, UTF-8 password, then the ZIP, streamed to disk. */
export async function receiveFullBackup(req: IncomingMessage, path: string): Promise<string> {
  const limit = 0xffffffff;
  const declared = Number(req.headers['content-length']);
  if (declared > limit + 4100) throw new HttpError(413, 'Backup exceeds the 4 GiB ZIP limit');
  const file = await open(path, 'wx', 0o600);
  let prefix = Buffer.alloc(0), length: number | null = null, password: string | null = null, total = 0;
  try {
    for await (const chunk of req) {
      let bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (password === null) {
        const needed = length === null ? 4 : 4 + length;
        const take = Math.min(bytes.length, needed - prefix.length);
        prefix = Buffer.concat([prefix, bytes.subarray(0, take)]); bytes = bytes.subarray(take);
        if (length === null && prefix.length === 4) {
          length = prefix.readUInt32BE();
          if (length < 8 || length > 4096) throw new HttpError(400, 'Invalid password length');
        }
        if (length !== null && prefix.length < 4 + length && bytes.length) {
          const n = Math.min(bytes.length, 4 + length - prefix.length);
          prefix = Buffer.concat([prefix, bytes.subarray(0, n)]); bytes = bytes.subarray(n);
        }
        if (length !== null && prefix.length === 4 + length) {
          try { password = new TextDecoder('utf-8', { fatal: true }).decode(prefix.subarray(4)); }
          catch { throw new HttpError(400, 'Invalid password encoding'); }
          if (password.length < 8 || password.length > 1024) throw new HttpError(400, 'Password must be between 8 and 1024 characters');
          prefix.fill(0); prefix = Buffer.alloc(0);
        }
      }
      if (password !== null && bytes.length) {
        total += bytes.length;
        if (total >= limit) throw new HttpError(413, 'Backup exceeds the 4 GiB ZIP limit');
        await file.writeFile(bytes);
      }
    }
    if (password === null || !total) throw new HttpError(400, 'Incomplete backup upload');
    return password;
  } finally { prefix.fill(0); await file.close(); }
}

export function backupError(err: unknown, restoring: boolean): HttpError {
  const e = err instanceof Error ? err : new Error('Unknown error');
  if ((e as NodeJS.ErrnoException).code === 'ENOSPC') return new HttpError(507, 'Not enough disk space for the backup operation');
  if (e.message === 'A restore is already pending') return new HttpError(409, e.message);
  if (/newer than this (?:TinyWebUI|Peyk|app)|unsupported backup database schema/i.test(e.message)) {
    return new HttpError(400, `Backup database schema is newer than ${APP_NAME}`);
  }
  if (/exceeds the ZIP size limit|exceeds the 4 GiB ZIP limit/i.test(e.message)) return new HttpError(413, 'Backup exceeds the 4 GiB ZIP limit');
  if (/exceeds 16 MiB/.test(e.message)) return new HttpError(413, 'A backup settings file exceeds the 16 MiB limit');
  if (e.message === 'Backup configuration would not start: local mode requires a loopback host'
    || e.message === 'Backup configuration would prevent TinyWebUI from starting') return new HttpError(400, e.message.replace('TinyWebUI', APP_NAME));
  if (!restoring) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return new HttpError(400, 'A library or MCP data file is missing. For a library file, back up without files');
    if (/R2 location marker/i.test(e.message)) return new HttpError(400, 'An R2 location marker is missing or invalid');
    if (/Library blob|library blob|backup source changed/i.test(e.message)) return new HttpError(400, 'A library file is missing, changed or does not match its stored hash');
    if (/Full backup needs file-based/.test(e.message)) return new HttpError(409, e.message);
    return new HttpError(500, 'Could not prepare the full backup');
  }
  return new HttpError(400, 'Wrong password or damaged backup');
}

export function transferRoutes({ config, library, multiUser, retrieval, restoreValidation, source, store, version }: Pick<RouteDeps, 'config' | 'library' | 'multiUser' | 'retrieval' | 'restoreValidation' | 'source' | 'store' | 'version'>): Route[] {
  const F = FEATURE.CHAT;
  /** Instructions and theme are per account: with sign-in off there is no one to keep them for (the theme lives in the browser). */
  const preferencesOf = (auth: SignedIn) => {
    if (!multiUser() || !auth.user) return null;
    const prefs = store.users.getPrefs(auth.user.id);
    return { instructions: prefs.instructions || null, theme: prefs.theme ?? null };
  };
  const restoreTargets = (): RestoreTargets => {
    const configPath = source.path(), secrets = source.secretsPath(), mcp = source.mcpPath();
    const database = source.dbPath(config());
    if (!configPath || !secrets || !mcp || database === ':memory:') throw new HttpError(409, 'Restore needs file-based settings and database');
    return { dataDir: source.dataDir(), database, config: configPath, secrets, mcp,
      files: library.directory(), mcpData: join(source.dataDir(), 'mcp') };
  };

  const backupPaths = () => ({ config: source.path(), secrets: source.secretsPath(), mcp: source.mcpPath(),
    mcpData: join(source.dataDir(), 'mcp') });

  return [
    { method: 'GET', path: /^\/api\/full-backup$/, feature: FEATURE.SETTINGS, handle: async ({ res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'admin_only' });
      const paths = backupPaths();
      if (!paths.config || !paths.secrets || !paths.mcp) throw backupError(new Error('Full backup needs file-based config, secrets and MCP settings'), false);
      try {
        const info = await fullBackupInfo({ ...paths, database: source.dbPath(config()), files: library.directory() });
        return json(res, 200, info satisfies FullBackupInfo);
      } catch (err) { throw backupError(err, false); }
    } },
    { method: 'GET', path: /^\/api\/full-restore$/, feature: FEATURE.SETTINGS, handle: ({ res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'admin_only' });
      return json(res, 200, { pending: pendingFullRestore(restoreTargets()) } satisfies FullRestoreStatus);
    } },
    { method: 'DELETE', path: /^\/api\/full-restore$/, feature: FEATURE.SETTINGS, handle: ({ res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'admin_only' });
      const cancelled = cancelFullRestore(restoreTargets());
      if (cancelled) audit('backup.restore_cancelled', { by: actor(auth) });
      return json(res, 200, { cancelled } satisfies FullRestoreCancelled);
    } },
    { method: 'POST', path: /^\/api\/full-restore$/, feature: FEATURE.SETTINGS, handle: async ({ req, res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'admin_only' });
      const targets = restoreTargets();
      const temp = await mkdtemp(join(tmpdir(), 'tinywebui-upload-')).catch(err => { throw backupError(err, true); });
      try {
        const archive = join(temp, 'backup.zip'), password = await receiveFullBackup(req, archive);
        let result;
        try { result = await queueFullRestore(archive, password, targets, restoreValidation); }
        catch (err) { throw backupError(err, true); }
        audit('backup.restore_queued', { by: actor(auth) });
        return json(res, 200, { pending: true, date: result.date, includesFiles: result.includesFiles } satisfies FullRestoreQueued);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw backupError(err, true);
      } finally { await rm(temp, { recursive: true, force: true }); }
    } },
    { method: 'POST', path: /^\/api\/full-backup$/, feature: FEATURE.SETTINGS, handle: async ({ req, res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'admin_only' });
      const body = await readJson(req);
      if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 1024) {
        return json(res, 400, { error: 'Password must be between 8 and 1024 characters' });
      }
      if (body.includeFiles !== undefined && typeof body.includeFiles !== 'boolean') {
        return json(res, 400, { error: 'includeFiles must be true or false' });
      }
      const includeFiles = body.includeFiles !== false;
      const temp = await mkdtemp(join(tmpdir(), 'tinywebui-download-')).catch(err => { throw backupError(err, false); });
      const archive = join(temp, 'backup.zip');
      try {
        try {
          await createFullBackup(archive, body.password, { store, library, app: version, includeFiles, paths: backupPaths() });
        } catch (err) { throw backupError(err, false); }
        const size = (await stat(archive)).size;
        audit('backup.full_download', { by: actor(auth) });
        res.writeHead(200, {
          'content-type': 'application/zip', 'content-length': size,
          'content-disposition': 'attachment; filename="tinywebui-full-' + today() + '.zip"',
          'cache-control': 'no-store'
        });
        await pipeline(createReadStream(archive), res);
      } finally { await rm(temp, { recursive: true, force: true }); }
    } },

    { method: 'GET', path: /^\/api\/chats\/([\w.-]+)\/export$/, feature: F, handle: ({ res, auth, url, params: [id] }) => {
      const chat = store.chats.get(id, auth.userId);
      if (!chat) return json(res, 404, { error: 'no such chat' });
      if (url.searchParams.get('format') === 'md') {
        return download(res, `${fileName(chat.title)}.md`, 'text/markdown; charset=utf-8', chatMarkdown(chat, store.messages.list(chat.id)));
      }
      const backup = buildBackup(store, [chat], { userId: auth.userId, app: version, parts: null });
      return download(res, `${fileName(chat.title)}.tinywebui.json`, 'application/json', JSON.stringify(backup, null, 2));
    } },

    { method: 'GET', path: /^\/api\/export$/, feature: F, handle: ({ res, auth }) => {
      const chats = store.chats.allFor(auth.userId);
      const backup = buildBackup(store, chats, {
        userId: auth.userId, app: version,
        parts: { folders: auth.features.has(FEATURE.FOLDERS), automations: auth.features.has(FEATURE.AUTOMATIONS), memories: auth.features.has(FEATURE.MEMORY), preferences: preferencesOf(auth) }
      });
      log.info(`export: ${chats.length} chats`);
      return download(res, `tinywebui-backup-${today()}.json`, 'application/json', JSON.stringify(backup));
    } },

    { method: 'POST', path: /^\/api\/import$/, feature: F, handle: async ({ req, res, auth }) => {
      const doc = await readJson(req, BACKUP_LIMIT);
      const cfg = config();
      const account = multiUser() && auth.user ? auth.user.id : null;
      const customize = account ? customizeFor(cfg, auth.role) : [];
      let result;
      try {
        result = importBackup(store, doc, {
          userId: auth.userId,
          folders: auth.features.has(FEATURE.FOLDERS),
          automations: auth.features.has(FEATURE.AUTOMATIONS),
          memories: auth.features.has(FEATURE.MEMORY),
          instructions: customize.includes('instructions'),
          themeAllowed: account
            ? (theme) => customize.includes('theme') && (theme === '' || (THEME_ID.test(theme) && (builtInIds().has(theme) || Boolean(store.themes.get(theme, account)))))
            : null
        });
      } catch (err) {
        if (err instanceof BackupError) return json(res, 400, { error: err.message });
        throw err;
      }
      // Search over earlier chats reads their vectors; new chats get theirs in the background.
      for (const id of result.chatIds) retrieval.ingest(CORPUS.CHATS, id).catch(() => {});
      log.info(`import: ${result.chats} chats, ${result.skipped} already here`);
      const { chatIds, ...summary } = result;
      return json(res, 200, summary satisfies ImportReply);
    } }
  ];
}
