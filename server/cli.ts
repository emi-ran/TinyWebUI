import { existsSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createConfigSource, DEFAULTS, WRITABLE, configProblems, type ConfigOptions, type McpServers } from './config/config.ts';
import { REASONING_REPLAY, LEGACY_TAGS, THINKING_CHOICES, THINKING_SEND } from './config/models.ts';
import { COMMAND_MEMORY_MAX_MB, CACHE_MODES, CACHE_TTLS, TOOL_APPROVALS, IMAGE_SIZES, IMAGE_QUALITIES, IMAGE_BACKGROUNDS, IMAGE_DETAILS, IMAGE_FORMATS } from '../shared/settings.ts';
import { RESEARCH_SEARCH_PROVIDERS } from '../shared/research.ts';
import {
  validateConfig, fingerprint, featuresFor, modelsFor, resolveAccess, keyClass, passwordProblem,
  FEATURES, BUILTIN_ROLES, ROLE_NAME, roleNames, STATUSES, FILE_ONLY, SECRET_KEYS, CUSTOMIZABLE
} from './access/policy.ts';
import { Store, SCHEMA_VERSION, MigrationRequiredError } from './store/index.ts';
import { serversIdentityProblems } from './access/mcp_identity.ts';
import { serveProblems } from './mcp_serve.ts';
import { hashPassword } from './access/auth.ts';
import { normalizeEmail } from './access/email.ts';
import { audit } from './audit.ts';
import { dirname, join, resolve } from 'node:path';
import { lockDatabaseInstance } from './store/instance_lock.ts';
import { inspectBackupDatabase, snapshotExternalDatabase } from './store/full_backup.ts';
import { createFullBackup } from './transfer/full_create.ts';
import { applyPendingFullRestore, cancelFullRestore, pendingFullRestore, queueFullRestore } from './transfer/full_pending.ts';
import type { RestoreTargets } from './transfer/full_apply.ts';
import type { UserRole, UserStatus } from './store/users.ts';

/** One `tinywebui <command>`: its arguments after the name, and the exit code. */
type Command = (args: string[], opts: ConfigOptions) => number | Promise<number>;

/**
 * The scriptable side of TinyWebUI: everything an agent (or a person) needs
 * to check, explain and change a deployment from files, without the UI.
 * Each command reads the same layers start() does and never writes a
 * generated sessionSecret as a side effect.
 */

const out = (v: unknown) => process.stdout.write(typeof v === 'string' ? `${v}\n` : `${JSON.stringify(v, null, 2)}\n`);
const flag = (args: string[], name: string) => { const i = args.indexOf(`--${name}`); return i === -1 ? undefined : args[i + 1]; };

function loadAll(opts: ConfigOptions) {
  const source = createConfigSource(opts);
  const cfg = source.load({ persistSecret: false });
  let servers: McpServers | null = null;
  let mcpError: string | null = null;
  try { servers = source.strictMcpServers(); } catch (err) { mcpError = `mcp.json: ${err.message}`; }
  return { source, cfg, servers: servers || {}, mcpError };
}

async function promptBackupPassword(label: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdin.setRawMode) throw new Error('Use a terminal or set TINYWEBUI_BACKUP_PASSWORD');
  process.stderr.write(label);
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.resume();
  try {
    const value = await new Promise<string>((resolveInput, reject) => {
      let password = '';
      const onData = (chunk: string) => {
        for (const char of chunk) {
          if (char === '\u0003' || char === '\u0004') { cleanup(); reject(new Error('Password entry cancelled')); return; }
          if (char === '\r' || char === '\n') { cleanup(); resolveInput(password); return; }
          if (char === '\u007f' || char === '\b') password = Array.from(password).slice(0, -1).join('');
          else if (char >= ' ' && password.length < 1024) password += char;
        }
      };
      const cleanup = () => { process.stdin.off('data', onData); };
      process.stdin.on('data', onData);
    });
    if (value.length < 8) throw new Error('Backup password must be at least 8 characters');
    return value;
  } finally {
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write('\n');
  }
}

export async function backupPassword(confirm = false, prompt = promptBackupPassword, supplied: string | null = process.env.TINYWEBUI_BACKUP_PASSWORD ?? null): Promise<string> {
  if (supplied !== null) {
    if (supplied.length < 8 || supplied.length > 1024) throw new Error('Backup password must be between 8 and 1024 characters');
    return supplied;
  }
  const password = await prompt('Backup password: ');
  if (confirm && password !== await prompt('Repeat backup password: ')) throw new Error('Backup passwords do not match');
  return password;
}

/** `backup` takes --no-files (no local file contents; R2 markers stay); `restore` does not. */
export function fullBackupArgs(args: string[], command: 'backup' | 'restore'): { file: string; includeFiles: boolean } {
  if (!args[0] || args[0].startsWith('--')) throw new Error('usage: tinywebui ' + command + ' <file.zip> [--no-files] [--config path]');
  const noFiles = command === 'backup' && args.slice(1).includes('--no-files');
  const extra = args.slice(1).filter(arg => !(command === 'backup' && arg === '--no-files'));
  if (extra.length && !(extra.length === 2 && extra[0] === '--config' && extra[1])) {
    throw new Error('Only a ZIP path, --config and --no-files (backup only) are accepted; use TINYWEBUI_BACKUP_PASSWORD for scripts');
  }
  return { file: resolve(args[0]), includeFiles: !noFiles };
}

function fullBackupTargets(opts: ConfigOptions): { targets: RestoreTargets; cfg: ReturnType<ReturnType<typeof createConfigSource>['load']>; source: ReturnType<typeof createConfigSource> } {
  const source = createConfigSource(opts), cfg = source.load({ persistSecret: false });
  const config = source.path(), secrets = source.secretsPath(), mcp = source.mcpPath(), database = source.dbPath(cfg);
  if (!config || !secrets || !mcp || database === ':memory:') throw new Error('Full backup needs file-based settings and database');
  const files = process.env.TINYWEBUI_FILES_DIR ? resolve(process.env.TINYWEBUI_FILES_DIR) : join(dirname(database), 'tinywebui-files');
  return { source, cfg, targets: { dataDir: source.dataDir(), database, config, secrets, mcp, files, mcpData: join(source.dataDir(), 'mcp') } };
}


function mcpProblems(servers: McpServers) {
  const problems: string[] = [];
  for (const [name, spec] of Object.entries(servers)) {
    if (!spec || (!spec.command && !spec.url)) problems.push(`mcp server "${name}" needs either "command" or "url"`);
  }
  return [...problems, ...serversIdentityProblems(servers), ...Object.entries(servers).flatMap(([n, s]) => (s ? serveProblems(n, s) : []))];
}

/** Server specs with credentials blanked: env values and header values. */
function redactServers(servers: McpServers): McpServers {
  const clean: McpServers = {};
  for (const [name, spec] of Object.entries(servers)) {
    const s = { ...spec };
    if (s.env) s.env = Object.fromEntries(Object.keys(s.env).map((k) => [k, '<redacted>']));
    if (s.headers) s.headers = Object.fromEntries(Object.keys(s.headers).map((k) => [k, '<redacted>']));
    clean[name] = s;
  }
  return clean;
}

const commands: Record<string, Command> = {
  async backup(args, opts) {
    const { file, includeFiles } = fullBackupArgs(args, 'backup'), { targets } = fullBackupTargets(opts);
    const password = await backupPassword(true);
    const release = lockDatabaseInstance(targets.database);
    try {
      if (!existsSync(targets.database)) throw new Error('Database does not exist');
      const schema = inspectBackupDatabase(targets.database);
      const app = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
      await createFullBackup(file, password, {
        store: { schemaVersion: () => schema, snapshot: dest => snapshotExternalDatabase(targets.database, dest) },
        library: { directory: () => targets.files, withBackupLock: fn => fn() },
        paths: { config: targets.config, secrets: targets.secrets, mcp: targets.mcp, mcpData: targets.mcpData }, app, includeFiles
      });
      audit('backup.full_download', { by: 'cli' });
      out('Full backup written to ' + file + (includeFiles ? '' : ' (without files)'));
      return 0;
    } finally { release(); }
  },
  async restore(args, opts) {
    const { file } = fullBackupArgs(args, 'restore'), { targets } = fullBackupTargets(opts);
    const password = await backupPassword();
    const release = lockDatabaseInstance(targets.database);
    try {
      if (pendingFullRestore(targets)) throw new Error('A restore is already pending; cancel it before using the CLI');
      const queued = await queueFullRestore(file, password, targets, { options: opts });
      if (!queued.includesFiles) out('This backup has no files. The files on this installation are kept.');
      let result: ReturnType<typeof applyPendingFullRestore>;
      try { result = applyPendingFullRestore(targets); }
      finally {
        // A rolled-back stage would block the next try, and the CLI has no other way to cancel it.
        if (pendingFullRestore(targets)?.phase === 'interrupted') cancelFullRestore(targets);
      }
      if (result !== 'applied') throw new Error('Restore was not applied: ' + result);
      audit('backup.restore_applied', { by: 'cli' });
      out('Restore applied. Previous data is in a pre-restore folder beside the data.');
      return 0;
    } finally { release(); }
  },
  /** Exit 0 with the fingerprint when the files are valid; exit 1 listing every problem. */
  validate(args, opts) {
    const { source, cfg, servers, mcpError } = loadAll(opts);
    // The merged config can be valid while config.json holds a mistake that
    // code happens to shadow today; flag that too, before it surfaces later.
    const raw = source.readFile();
    const shadowed = raw.access === undefined ? []
      : validateConfig({ authMode: 'local', access: raw.access }).map((p) => `config.json: ${p}`);
    const problems = [...configProblems(cfg), ...shadowed, ...(mcpError ? [mcpError] : mcpProblems(servers))];
    if (problems.length) {
      for (const p of problems) process.stderr.write(`error: ${p}\n`);
      return 1;
    }
    const inFile = source.secretsInFile();
    if (inFile.length) process.stderr.write(`note: ${source.path()} holds ${inFile.join(', ')}; the server moves them to ${source.secretsPath()} when it starts\n`);
    out(`ok ${fingerprint(cfg, servers)}`);
    return 0;
  },

  fingerprint(args, opts) {
    const { cfg, servers } = loadAll(opts);
    out(fingerprint(cfg, servers));
    return 0;
  },

  /**
   * What is actually in effect, and how each setting can change. With
   * --role, just what that role gets. Secrets show only as set/unset.
   */
  effective(args, opts) {
    const { source, cfg, servers } = loadAll(opts);
    const locked = source.lockedKeys();
    const roleFor = (role: UserRole | null) => ({
      features: [...featuresFor(cfg, role)],
      models: modelsFor(cfg, role)
    });
    const role = flag(args, 'role');
    if (role) {
      if (!roleNames(cfg).includes(role)) { process.stderr.write(`error: unknown role "${role}" (known: ${roleNames(cfg).join(', ')})\n`); return 1; }
      out({ role, authMode: cfg.authMode, ...roleFor(role) });
      return 0;
    }
    const settings: Record<string, unknown> = {};
    const values = cfg as unknown as Record<string, unknown>;
    for (const key of Object.keys(cfg).sort()) {
      if (key === 'access') continue;
      const value = SECRET_KEYS.has(key) ? (values[key] ? '<set>' : '<unset>') : values[key];
      settings[key] = { value, change: WRITABLE.has(key) || FILE_ONLY.has(key) ? keyClass(key, locked) : 'file-only' };
    }
    const access = resolveAccess(cfg);
    out({
      fingerprint: fingerprint(cfg, servers),
      files: { config: source.path(), secrets: source.secretsPath(), mcp: source.mcpPath() || '(in code)' },
      authMode: cfg.authMode,
      roles: ['multiuser', 'trusted-header'].includes(cfg.authMode)
        ? Object.fromEntries(roleNames(cfg).map((r) => [r, roleFor(r)]))
        : { you: roleFor(null) },
      access: ['multiuser', 'trusted-header'].includes(cfg.authMode)
        ? { bootstrapAdmins: access.bootstrapAdmins, newUsers: access.newUsers, users: access.users }
        : undefined,
      mcpServers: { locked: source.mcpLocked, servers: redactServers(servers) },
      settings
    });
    return 0;
  },

  /**
   * users list            provisioned users, with any decision pinned in the files
   * users set <id> [--role admin|user|<custom role>] [--status pending|approved|disabled] [--clear]
   *                       records the decision in config.json (a running
   *                       server picks it up through its file watch)
   * users password <email> [--stdin]
   *                       break glass: a new password for a local account,
   *                       generated and printed (or read from stdin), and
   *                       every session of it signed out. Whoever can run
   *                       this on the server already holds the database.
   */
  users(args, opts) {
    const [sub, externalId] = args;
    const { source, cfg } = loadAll(opts);
    const access = resolveAccess(cfg);
    if (sub === 'list' || !sub) {
      const dbFile = source.dbPath(cfg);
      const rows = dbFile !== ':memory:' && existsSync(dbFile) ? (() => {
        const store = new Store(dbFile);
        try { return store.users.list(); } finally { store.close(); }
      })() : [];
      const seen = new Set();
      const users: Record<string, unknown>[] = rows.map((u) => {
        seen.add(u.external_id);
        return {
          externalId: u.external_id, email: u.email, name: u.name, role: u.role, status: u.status,
          chats: u.chat_count, lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString() : null,
          pinned: access.bootstrapAdmins.includes(u.external_id as string) ? 'bootstrapAdmins' : access.users[u.external_id as string] || null
        };
      });
      // Decisions for people who have not signed in yet still belong in the list.
      for (const [id, pin] of Object.entries(access.users)) if (!seen.has(id)) users.push({ externalId: id, pinned: pin, provisioned: false });
      for (const id of access.bootstrapAdmins) if (!seen.has(id)) users.push({ externalId: id, pinned: 'bootstrapAdmins', provisioned: false });
      out(users);
      return 0;
    }
    if (sub === 'set') {
      if (!externalId) { process.stderr.write('usage: tinywebui users set <gateway user id> [--role r] [--status s] [--clear]\n'); return 1; }
      if (!source.path()) { process.stderr.write('error: no config file to write to\n'); return 1; }
      if (source.codeAccessUsers()[externalId] || access.bootstrapAdmins.includes(externalId)) {
        process.stderr.write(`error: "${externalId}" is declared in tinywebui.config.js; change it there\n`);
        return 1;
      }
      const role = flag(args, 'role');
      const status = flag(args, 'status');
      const clear = args.includes('--clear');
      if (!clear && role === undefined && status === undefined) { process.stderr.write('error: nothing to set (use --role, --status or --clear)\n'); return 1; }
      if (role !== undefined && !roleNames(cfg).includes(role)) { process.stderr.write(`error: role must be one of ${roleNames(cfg).join(', ')}\n`); return 1; }
      if (status !== undefined && !STATUSES.includes(status as UserStatus)) { process.stderr.write(`error: status must be one of ${STATUSES.join(', ')}\n`); return 1; }
      const file = source.readFile();
      const fileAccess = file.access && typeof file.access === 'object' ? file.access : {};
      const users = { ...(fileAccess.users || {}) };
      if (clear) delete users[externalId];
      else users[externalId] = { ...(users[externalId] || {}), ...(role ? { role } : {}), ...(status ? { status } : {}) };
      source.writeFile({ ...file, access: { ...fileAccess, users } });
      out(clear ? `cleared ${externalId}` : `${externalId}: ${JSON.stringify(users[externalId])}`);
      return 0;
    }
    if (sub === 'password') {
      const email = normalizeEmail(externalId);
      if (!email) { process.stderr.write('usage: tinywebui users password <email> [--stdin]\n'); return 1; }
      if (cfg.authMode !== 'multiuser') { process.stderr.write(`error: authMode is ${cfg.authMode}; passwords belong to the sign-in gateway, not TinyWebUI\n`); return 1; }
      const dbFile = source.dbPath(cfg);
      if (dbFile === ':memory:' || !existsSync(dbFile)) { process.stderr.write(`error: no database at ${dbFile}\n`); return 1; }
      let password: string;
      if (args.includes('--stdin')) {
        password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
        const problem = passwordProblem(password);
        if (problem) { process.stderr.write(`error: ${problem}\n`); return 1; }
      } else {
        // Comfortably past the rule, and easy to read out loud or paste.
        password = randomBytes(18).toString('base64url');
      }
      const store = new Store(dbFile);
      try {
        const user = store.users.byEmail(email);
        if (!user?.password_hash) {
          const local = store.users.list().filter((u) => u.has_password).map((u) => `${u.email} (${u.role})`);
          process.stderr.write(`error: no local account with that email${local.length ? `; local accounts: ${local.join(', ')}` : ''}\n`);
          return 1;
        }
        store.users.setPassword(user.id, hashPassword(password));
        store.users.deleteUserSessions(user.id);
        audit('auth.password_changed', { userId: user.id, by: 'cli' });
        out(args.includes('--stdin') ? `password set for ${user.email}` : `new password for ${user.email}: ${password}`);
        out('Every session of this account was signed out. Sign in, then change it under Settings > Account.');
        if (user.status !== 'approved') out(`note: this account is ${user.status}; it cannot sign in until it is approved.`);
        return 0;
      } finally { store.close(); }
    }
    process.stderr.write(`error: unknown users command "${sub}" (list, set, password)\n`);
    return 1;
  },

  schema() {
    out(configSchema());
    return 0;
  },


  config(args, opts) {
    if (args[0] !== 'show') { process.stderr.write('usage: tinywebui config show [--role user|admin]\n'); return 1; }
    return commands.effective(args.slice(1), opts);
  },

  /**
   * Brings the database to the current schema, as a deliberate deployment
   * step (pair it with autoMigrate: false). --check changes nothing and
   * exits 1 when a migration is due.
   */
  migrate(args, opts) {
    const { source, cfg } = loadAll(opts);
    const file = source.dbPath(cfg);
    if (file === ':memory:') { out('in-memory database: nothing to migrate'); return 0; }
    if (args.includes('--check')) {
      if (!existsSync(file)) { out(`no database yet at ${file}; it will be created at schema ${SCHEMA_VERSION}`); return 0; }
      try {
        new Store(file, { migrate: false }).close();
        out(`up to date: schema ${SCHEMA_VERSION}`);
        return 0;
      } catch (err) {
        if (!(err instanceof MigrationRequiredError)) throw err;
        process.stderr.write(`${err.message}\n`);
        return 1;
      }
    }
    const store = new Store(file);
    try {
      out(store.migratedFrom === null ? `created ${file} at schema ${SCHEMA_VERSION}`
        : store.migratedFrom === SCHEMA_VERSION ? `up to date: schema ${SCHEMA_VERSION}`
        : `migrated ${file} from schema ${store.migratedFrom} to ${SCHEMA_VERSION}`);
    } finally { store.close(); }
    return 0;
  },

  /**
   * Checks everything a deployment depends on, one line per check, and
   * exits 1 if any failed: node version, config, database, the model
   * endpoint, and each enabled MCP server (connected, then closed).
   */
  async doctor(args, opts) {
    const checks: { check: string; ok: boolean; detail?: unknown }[] = [];
    const check = async (name: string, fn: () => unknown) => {
      try { const detail = await fn(); checks.push({ check: name, ok: true, ...(detail ? { detail } : {}) }); }
      catch (err) { checks.push({ check: name, ok: false, detail: err.message }); }
    };
    let loaded: ReturnType<typeof loadAll> | undefined;
    await check('node', () => {
      // node:sqlite is available without a flag from 22.13.
      const [major, minor] = process.versions.node.split('.').map(Number);
      if (major < 22 || (major === 22 && minor < 13)) throw new Error(`node ${process.versions.node}; TinyWebUI needs 22.13 or later`);
      return process.versions.node;
    });
    await check('config', () => {
      loaded = loadAll(opts);
      const problems = [...configProblems(loaded.cfg), ...(loaded.mcpError ? [loaded.mcpError] : mcpProblems(loaded.servers))];
      if (problems.length) throw new Error(problems.join('; '));
      return `fingerprint ${fingerprint(loaded.cfg, loaded.servers)}`;
    });
    if (loaded) {
      const { source, cfg, servers } = loaded;
      await check('database', () => {
        const file = source.dbPath(cfg);
        if (file === ':memory:') return 'in memory';
        if (!existsSync(file)) return `${file} will be created`;
        let store: Store;
        try { store = new Store(file, { migrate: false }); } catch (err) {
          // Behind is fine when startup is allowed to migrate; it is only a
          // failure for deployments that migrate as a separate step.
          if (err instanceof MigrationRequiredError && cfg.autoMigrate !== false && !/newer/.test(err.message)) {
            return `${err.message.split(':')[0]}; will migrate on start (autoMigrate)`;
          }
          throw err;
        }
        try { return `${file} at schema ${store.schemaVersion()}`; } finally { store.close(); }
      });
      const endpoints = [
        ...(cfg.baseUrl ? [{ name: 'model endpoint', baseUrl: cfg.baseUrl, apiKey: cfg.apiKey }] : []),
        ...cfg.connectors.map((c) => ({ name: `connector ${c.id}`, baseUrl: String(c.baseUrl).replace(/\/+$/, ''), apiKey: c.apiKey || '' }))
      ];
      if (!endpoints.length) await check('model endpoint', () => { throw new Error('none: add a connector and its models in Settings'); });
      for (const ep of endpoints) {
        await check(ep.name, async () => {
          const r = await fetch(`${ep.baseUrl}/models`, {
            headers: ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {},
            signal: AbortSignal.timeout(8000)
          });
          // Some OpenAI-compatible servers have no /models; reachable is what counts.
          if (r.status >= 500) throw new Error(`${r.status} from ${ep.baseUrl}/models`);
          if (r.status === 401 || r.status === 403) throw new Error(`${r.status} from ${ep.baseUrl}: check apiKey`);
          return `${ep.baseUrl} answered ${r.status}`;
        });
      }
      await check('retrieval', () => {
        if (!cfg.embeddingSearch) return 'lexical (SQLite FTS5); search embeddings disabled';
        if (!cfg.embeddingBaseUrl || !cfg.embeddingModel) return 'lexical (SQLite FTS5); embedding endpoint or model not configured';
        return 'hybrid search configured; provider availability is checked when used';
      });
      const { McpHub } = await import('./mcp.ts');
      for (const [name, spec] of Object.entries(servers)) {
        if (spec?.disabled) { checks.push({ check: `mcp ${name}`, ok: true, detail: 'disabled' }); continue; }
        await check(`mcp ${name}`, async () => {
          const hub = await new McpHub({ [name]: spec }, { dataDir: source.dataDir(), secret: source.mcpSecret }).connect();
          try {
            if (hub.errors.length) throw new Error(hub.errors.join('; '));
            return `${hub.tools.length} tool(s)`;
          } finally { await hub.close(); }
        });
      }
    }
    for (const c of checks) out(JSON.stringify(c));
    return checks.every((c) => c.ok) ? 0 : 1;
  }
};

/** A JSON Schema for config.json (and the `config` block of tinywebui.config.js). */
export function configSchema() {
  const typeOf = (v: unknown) => (v === null ? ['number', 'null'] : Array.isArray(v) ? 'array' : typeof v);
  const properties: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    properties[k] = {
      type: typeOf(v),
      'x-change': FILE_ONLY.has(k) ? 'file-only' : WRITABLE.has(k) ? 'editable (UI writes it back here)' : 'file-only'
    };
  }
  properties.profileMemoryLimit = { type: 'integer', minimum: 1000, maximum: 100000, default: 16000, 'x-change': 'editable (UI writes it back here)' };
  properties.commandMemoryMb = { type: 'integer', minimum: 64, maximum: COMMAND_MEMORY_MAX_MB, default: 2048, 'x-change': 'file-only' };
  properties.authMode = { enum: ['local', 'multiuser', 'trusted-header'], 'x-change': 'file-only' };
  properties.toolApproval = { enum: TOOL_APPROVALS, 'x-change': 'editable (UI writes it back here)' };
  properties.imageSize = { enum: IMAGE_SIZES, 'x-change': 'editable (UI writes it back here)' };
  properties.imageQuality = { enum: IMAGE_QUALITIES, 'x-change': 'editable (UI writes it back here)' };
  properties.imageBackground = { enum: IMAGE_BACKGROUNDS, 'x-change': 'editable (UI writes it back here)' };
  properties.imageDetail = { enum: IMAGE_DETAILS, 'x-change': 'editable (UI writes it back here)' };
  properties.imageFormat = { enum: IMAGE_FORMATS, 'x-change': 'editable (UI writes it back here)' };
  properties.researchSearchProvider = { enum: RESEARCH_SEARCH_PROVIDERS, 'x-change': 'editable (UI writes it back here)' };
  properties.trustedProxyCidrs = { type: 'array', items: { type: 'string' }, 'x-change': 'file-only' };
  const featureList = { oneOf: [{ const: '*' }, { type: 'array', items: { enum: FEATURES }, uniqueItems: true }] };
  const role = {
    type: 'object', additionalProperties: false,
    properties: {
      research: {
        type: 'object', additionalProperties: false, properties: {
          model: { type: 'string' }, readerModel: { type: 'string' }, allowDeep: { type: 'boolean' },
          ...Object.fromEntries(['daily', 'timeMs', 'searches', 'pages', 'tokens'].map(k => [k, { type: 'integer', minimum: 1 }]))
        }
      },
      features: featureList, models: { oneOf: [{ const: '*' }, { type: 'array', items: { type: 'string' } }] },
      customize: { type: 'array', items: { enum: CUSTOMIZABLE }, uniqueItems: true, description: 'What this role may personalise; defaults to access.customize.' },
      settings: {
        type: 'object', additionalProperties: false,
        description: "What this role's people get over the global and per-model values; a key left out inherits.",
        properties: {
          systemPrompt: { type: 'string', description: 'Replaces the system prompt (and a model\'s own) for this role.' },
          model: { type: 'string', description: "The model new chats start with: one of this role's models. A person's own pick still wins." },
          temperature: { type: 'number', minimum: 0, maximum: 2 },
          maxTokens: { type: 'integer', minimum: 1 },
          maxToolRounds: { type: 'integer', minimum: 1, maximum: 50 },
          askUserTimeoutSeconds: { type: 'integer', minimum: 0, maximum: 86400 },
          toolApproval: { enum: TOOL_APPROVALS }
        }
      },
      modelSettings: {
        type: 'object',
        description: "Per model (a catalog id this role may use): what this role's chats on that model run with, over its settings; a key left out inherits.",
        additionalProperties: {
          type: 'object', additionalProperties: false,
          properties: {
            systemPrompt: { type: 'string', description: 'Replaces the system prompt for this role on this model.' },
            temperature: { type: 'number', minimum: 0, maximum: 2 },
            maxTokens: { type: 'integer', minimum: 1 },
            maxToolRounds: { type: 'integer', minimum: 1, maximum: 50 },
            toolApproval: { enum: TOOL_APPROVALS }
          }
        }
      }
    }
  };
  properties.retrieval = {
    type: 'object', additionalProperties: false, 'x-change': 'file-only (restart to apply)',
    properties: {
      mode: { description: 'Deprecated and ignored.' },
      model: { description: 'Deprecated and ignored.' },
      modelDir: { description: 'Deprecated and ignored.' },
      modelSha256: { description: 'Deprecated and ignored.' },
      denseWeight: { type: 'number', exclusiveMinimum: 0, exclusiveMaximum: 1 },
      rrfK: { type: 'integer', minimum: 0 },
      queryPrefix: { description: 'Deprecated and ignored.' },
      documentPrefix: { description: 'Deprecated and ignored.' },
      chunkOverlap: { description: 'Deprecated and ignored.' },
      passageSize: { type: 'integer', minimum: 200, maximum: 20000 },
      passageOverlap: { type: 'integer', minimum: 0, description: 'Less than half of passageSize.' }
    }
  };
  const num = { type: ['number', 'null'] };
  const modelEntry = (nested: boolean) => ({
    type: 'object', additionalProperties: false, required: ['id'],
    properties: {
      id: { type: 'string', description: 'Stable handle: what model, roles and prefs name.' },
      model: { type: 'string', description: "Provider model id; defaults to id." },
      label: { type: 'string', description: 'What people see in the picker.' },
      description: { type: 'string' },
      enabled: { type: 'boolean', description: 'false: keep the settings, hide and refuse the model.' },
      ...(nested ? {} : { connector: { type: 'string', description: 'Older flat form: id of an entry in connectors. Prefer listing the model under that connector.' } }),
      images: { type: 'boolean', description: 'false: people cannot send this model images. Default true.' },
      tools: { type: 'boolean', description: 'false: the model is offered no tools. Default true.' },
      tags: { type: 'array', items: { enum: LEGACY_TAGS }, uniqueItems: true, description: 'Older form of images/tools: listed tags without vision mean images off.' },
      systemPrompt: { type: 'string', description: 'Replaces the top-level systemPrompt for this model.' },
      temperature: num,
      maxTokens: num,
      maxToolRounds: { type: 'integer', minimum: 0 },
      cacheMode: { enum: CACHE_MODES },
      cacheTtl: { enum: CACHE_TTLS },
      reasoningReplay: { enum: REASONING_REPLAY },
      thinking: {
        type: 'object', additionalProperties: false, description: 'How hard the model thinks; several choices let people switch from the model menu.',
        properties: {
          default: { enum: THINKING_CHOICES, description: "provider: send nothing, so the provider's own default applies (the default)" },
          choices: { type: 'array', items: { enum: THINKING_CHOICES }, uniqueItems: true },
          send: { enum: THINKING_SEND, description: 'auto: guessed from the endpoint' }
        }
      },
      extraBody: { type: 'object', description: 'Merged over the global extraBody.' }
    }
  });
  properties.connectors = {
    type: 'array', 'x-change': 'editable (UI writes it back here)',
    description: 'Named endpoints, each with the models it serves. apiKey is a secret: prefer an env var in committed config.',
    items: {
      type: 'object', additionalProperties: false, required: ['id', 'baseUrl'],
      properties: {
        id: { type: 'string' }, label: { type: 'string' }, baseUrl: { type: 'string' }, apiKey: { type: 'string' },
        models: { type: 'array', items: modelEntry(true), description: 'Catalog entries served by this connector.' }
      }
    }
  };
  properties.models = {
    type: 'array', 'x-change': 'editable (UI writes it back here)',
    description: 'The model catalog on the default endpoint (models of a connector go under it). Empty everywhere: any model id. Listed: only these can be picked, by id, shown by label. Top-level settings are the defaults each entry may override.',
    items: modelEntry(false)
  };
  properties.access = {
    type: 'object', additionalProperties: false, 'x-change': 'file-only (admins write access.users back)',
    properties: {
      bootstrapAdmins: { type: 'array', items: { type: 'string' }, description: 'Gateway user ids that are always approved admins.' },
      newUsers: { enum: ['approved', 'pending'] },
      allowRequests: { type: 'boolean', description: 'multiuser: people may ask for an account from the sign-in page; an admin approves each. Off unless true.' },
      customize: { type: 'array', items: { enum: CUSTOMIZABLE }, uniqueItems: true, description: 'What a role may personalise, unless it says.' },
      roles: {
        type: 'object', properties: Object.fromEntries(BUILTIN_ROLES.map((r) => [r, role])),
        propertyNames: { pattern: ROLE_NAME.source }, additionalProperties: role,
        description: 'admin and user always exist; any other name is a custom role.'
      },
      users: {
        type: 'object',
        additionalProperties: {
          type: 'object', additionalProperties: false,
          properties: { role: { type: 'string', description: 'admin, user, or a role in access.roles' }, status: { enum: STATUSES } }
        }
      }
    }
  };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'TinyWebUI configuration',
    type: 'object',
    properties
  };
}

export async function runCli(command: string, args: string[], opts: ConfigOptions): Promise<number | null> {
  const fn = commands[command];
  if (!fn) return null;
  return fn(args, opts);
}
