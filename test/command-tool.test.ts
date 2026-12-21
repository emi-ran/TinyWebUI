import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { COMMAND_LIMITS, FairCommandQueue, memoryBytes, runSandbox, sandboxAvailable } from '../server/tools/command_runner.ts';
import { callCommand, cleanStaleWork, commandToolDef, deleteWork, validChatId, workPath } from '../server/tools/command_tool.ts';
import { configProblems, DEFAULTS } from '../server/config/config.ts';
import { commandAuthRisk } from '../server/tools/command_access.ts';
import { resolveAuth } from '../server/access/auth_gate.ts';
import type { IncomingMessage } from 'node:http';
import { Store } from '../server/store/index.ts';
import { createLibrary } from '../server/files/library.ts';
import { toolAvailable } from '../server/server.ts';
import { FEATURE } from '../shared/features.ts';

test('definition, default gate and chat path validation', () => {
  assert.equal(commandToolDef().function.name, 'run_command');
  assert.deepEqual(commandToolDef().function.parameters.required, ['command']);
  assert.equal(DEFAULTS.commandTool, false);
  assert.equal(toolAvailable('run_command', DEFAULTS, new Set([FEATURE.ATTACHMENTS])), false);
  assert.equal(toolAvailable('run_command', { ...DEFAULTS, commandTool: true }, new Set()), false);
  assert.equal(toolAvailable('run_command', { ...DEFAULTS, commandTool: true }, new Set([FEATURE.ATTACHMENTS])), true);
  assert.equal(validChatId(randomUUID()), true);
  assert.equal(validChatId('imported-chat_1'), true);
  for (const id of ['../other', '.', 'a/b', '']) assert.equal(validChatId(id), false);
  assert.throws(() => workPath({ directory: () => 'root' } as never, '../other'));
  if (process.platform !== 'linux') assert.equal(sandboxAvailable(), false);
});

test('queue limits each user and lets another user bypass a blocked job', async () => {
  const queue = new FairCommandQueue(2); let running = 0, max = 0;
  const started: string[] = [], releases = new Map<string, () => void>();
  const task = (id: string, owner: string) => queue.run(owner, async () => {
    started.push(id); running++; max = Math.max(max, running);
    await new Promise<void>(resolve => releases.set(id, resolve)); running--;
  });
  const tasks = [task('a1', 'alice'), task('a2', 'alice'), task('b1', 'bob'), task('c1', 'carol')];
  await new Promise(r => setImmediate(r)); assert.deepEqual(started, ['a1', 'b1']);
  releases.get('b1')!(); await new Promise(r => setImmediate(r)); assert.deepEqual(started, ['a1', 'b1', 'c1']);
  releases.get('a1')!(); await new Promise(r => setImmediate(r)); assert.deepEqual(started, ['a1', 'b1', 'c1', 'a2']);
  releases.get('c1')!(); releases.get('a2')!(); await Promise.all(tasks); assert.equal(max, 2);
});

test('authentication gate refuses local and trusted local or host networks', () => {
  assert.match(commandAuthRisk({ authMode: 'local', trustedProxyCidrs: [] })!, /local/);
  assert.equal(commandAuthRisk({ authMode: 'multiuser', trustedProxyCidrs: ['127.0.0.0/8'] }), null);
  for (const cidr of ['127.3.0.0/16', '127.0.0.0/8', '0.0.0.0/0', '::1/128', '::/0', '172.19.0.0/16', 'fd00::/64']) {
    assert.ok(commandAuthRisk({ authMode: 'trusted-header', trustedProxyCidrs: [cidr] }, ['172.19.0.4', 'fd00::5']), cidr);
  }
  assert.equal(commandAuthRisk({ authMode: 'trusted-header', trustedProxyCidrs: ['10.0.0.0/8'] }, ['172.19.0.4']), null);
  assert.equal(toolAvailable('run_command', { ...DEFAULTS, commandTool: true, authMode: 'local' }, new Set([FEATURE.ATTACHMENTS])), false);
});

test('multiuser refuses a loopback API request without a session', () => {
  const store = new Store(':memory:');
  try {
    const req = { headers: {}, socket: { remoteAddress: '127.0.0.1' } } as IncomingMessage;
    const auth = resolveAuth(req, '/api/chats', { ...DEFAULTS, authMode: 'multiuser' }, store);
    assert.equal(auth.unauthorized, true); assert.equal(auth.userId, undefined); assert.equal(auth.features.size, 0);
  } finally { store.close(); }
});

test('PSS takes precedence and RSS is the fallback; memory setting is bounded', () => {
  assert.equal(memoryBytes('VmRSS: 900 kB', 'Pss: 400 kB'), 400 * 1024);
  assert.equal(memoryBytes('VmRSS: 900 kB'), 900 * 1024);
  assert.equal(DEFAULTS.commandMemoryMb, 2048);
  assert.ok(configProblems({ commandMemoryMb: 8193 }).some(p => p.includes('commandMemoryMb')));
  assert.ok(!configProblems({ commandMemoryMb: 512 }).some(p => p.includes('commandMemoryMb')));
});

function fakeSpawn(mode: 'output' | 'hang' | 'memory') {
  return (() => {
    const child = new EventEmitter() as EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => boolean; pid?: number };
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    if (mode === 'memory') child.pid = 99999999;
    child.kill = () => { setImmediate(() => child.emit('close', null)); return true; };
    if (mode === 'output') setImmediate(() => { child.stdout.write(Buffer.alloc(64, 65)); child.stderr.write(Buffer.alloc(64, 66)); child.emit('close', 0); });
    return child;
  }) as never;
}
test('output is bounded and a timeout kills the process', async () => {
  const small = { ...COMMAND_LIMITS, outputBytes: 16, timeoutMs: 30 };
  const output = await runSandbox('ignored', 'ignored', undefined, small, fakeSpawn('output'));
  assert.match(output.stdout, /^A{16}\n\[truncated\]$/); assert.match(output.stderr, /^B{16}\n\[truncated\]$/);
  const timeout = await runSandbox('ignored', 'ignored', undefined, small, fakeSpawn('hang'));
  assert.equal(timeout.reason, 'time limit exceeded');
  const memory = await runSandbox('ignored', 'ignored', undefined, { ...small, timeoutMs: 1000 }, fakeSpawn('memory'), () => COMMAND_LIMITS.memoryBytes + 1);
  assert.equal(memory.reason, 'memory limit exceeded');
});

test('stale and deleted workspaces are removed without traversing invalid ids', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-work-test-')); const library = { directory: () => root } as never;
  const old = randomUUID(), recent = randomUUID();
  try {
    await mkdir(workPath(library, old), { recursive: true }); await mkdir(workPath(library, recent), { recursive: true });
    const past = new Date(Date.now() - COMMAND_LIMITS.staleMs - 60_000); await utimes(workPath(library, old), past, past);
    await cleanStaleWork(library); assert.deepEqual(await readdir(join(root, 'work')), [recent]);
    await deleteWork(library, recent); assert.deepEqual(await readdir(join(root, 'work')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an output directory replaced with a symlink is never read', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-link-test-')); const store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(root, 'db'), config: () => DEFAULTS });
  try {
    const chat = store.chats.create({}, null)!, secret = join(root, 'outside');
    await mkdir(secret); await writeFile(join(secret, 'secret.txt'), 'private');
    const execute = async (work: string) => {
      await rm(join(work, 'out'), { recursive: true }); await symlink(secret, join(work, 'out'), 'junction');
      return { stdout: '', stderr: '', reason: '', code: 0 };
    };
    const result = await callCommand({ command: 'ignored' }, { store, chatId: chat.id, userId: null, library, fileMaxMb: 10, budget: 8000, unattended: false, askUser: null, attachImage: () => {}, execute });
    assert.match(result, /output directory was replaced/); assert.equal(store.files.list(null, null).length, 0);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('visible input is copied, output saved, and oversized work removed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-output-test-')); const store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(root, 'db'), config: () => DEFAULTS });
  try {
    const chat = store.chats.create({}, null)!;
    await library.save(Readable.from(['source']), { projectId: null, chatId: chat.id, name: 'source.txt', mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    const base = { store, chatId: chat.id, userId: null, library, fileMaxMb: 10, budget: 8000, unattended: false, askUser: null, attachImage: () => {} };
    assert.match(await callCommand({ command: 'ignored' }, { ...base, allowed: () => false }), /not available/);
    const execute = async (work: string, _command: string, _signal?: AbortSignal, limits = COMMAND_LIMITS) => {
      assert.deepEqual(await readdir(join(work, 'in')), ['1-source.txt']);
      assert.equal(limits.memoryBytes, 2048 * 1024 * 1024);
      await mkdir(join(work, '.browser-profiles')); await mkdir(join(work, '.browser-cache'));
      await writeFile(join(work, '.browser-profiles', 'profile'), 'profile');
      await writeFile(join(work, '.browser-cache', 'cache'), 'cache');
      await writeFile(join(work, 'out', 'result.txt'), 'result');
      return { stdout: '', stderr: '', reason: '', code: 0 };
    };
    assert.match(await callCommand({ command: 'ignored' }, { ...base, execute }), /result.txt/);
    await assert.rejects(readdir(join(workPath(library, chat.id), '.browser-profiles')), { code: 'ENOENT' });
    await assert.rejects(readdir(join(workPath(library, chat.id), '.browser-cache')), { code: 'ENOENT' });
    assert.ok(store.files.list(null, null).some(f => f.name === 'result.txt' && f.source === 'model'));
    const oversized = async (work: string) => {
      const path = join(work, 'large'); await writeFile(path, ''); await truncate(path, COMMAND_LIMITS.diskBytes + 1);
      return { stdout: '', stderr: '', reason: '', code: 0 };
    };
    assert.match(await callCommand({ command: 'ignored' }, { ...base, execute: oversized }), /disk limit exceeded/);
    await assert.rejects(readdir(workPath(library, chat.id)), { code: 'ENOENT' });
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('system Chromium helper opens and closes a temporary profile in bubblewrap', { skip: !(sandboxAvailable() && existsSync('/usr/bin/chromium') && existsSync('/opt/pylibs/peyk_browser.py')) && 'sandbox or image Chromium helper unavailable' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-chromium-test-'));
  try {
    await mkdir(join(root, 'home'));
    const command = "python3 -c \"from peyk_browser import browser; ctx=browser(); c=ctx.__enter__(); p=c.new_page(); p.set_content('<title>Peyk</title>'); print(p.title()); ctx.__exit__(None,None,None)\"";
    const result = await runSandbox(root, command, undefined, { ...COMMAND_LIMITS, timeoutMs: 20000 });
    assert.equal(result.reason, ''); assert.equal(result.code, 0, result.stderr); assert.match(result.stdout, /Peyk/);
    assert.deepEqual(await readdir(join(root, '.browser-profiles')), []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('real sandbox isolates paths and saves generated output', { skip: !sandboxAvailable() && 'bubblewrap unavailable' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-sandbox-test-')); const store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(root, 'db'), config: () => DEFAULTS });
  try {
    const chat = store.chats.create({}, null)!;
    const other = store.chats.create({}, null)!; await mkdir(workPath(library, other.id), { recursive: true });
    await library.save(Readable.from(['input']), { projectId: null, chatId: chat.id, name: 'input.txt', mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    const ctx = { store, chatId: chat.id, userId: null, library, fileMaxMb: 10, budget: 8000, unattended: false, askUser: null, attachImage: () => {} };
    const result = await callCommand({ command: `[ ! -e /data ] && [ ! -e '${workPath(library, other.id)}' ] && cat in/* > out/result.txt && printf ' result' >> out/result.txt` }, ctx);
    assert.match(result, /Exit code: 0/); assert.match(result, /result.txt/);
    assert.ok(store.files.list(null, null).some(f => f.name === 'result.txt' && f.source === 'model'));
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('real sandbox kills timed-out and memory-heavy commands', { skip: !sandboxAvailable() && 'bubblewrap unavailable' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-limits-test-'));
  try {
    const timeout = await runSandbox(root, 'sleep 10', undefined, { ...COMMAND_LIMITS, timeoutMs: 300 });
    assert.equal(timeout.reason, 'time limit exceeded');
    const memory = await runSandbox(root, "python3 -c 'import time; x=bytearray(300*1024*1024); time.sleep(3)'", undefined, { ...COMMAND_LIMITS, memoryBytes: 256 * 1024 * 1024, timeoutMs: 10000 });
    assert.equal(memory.reason, 'memory limit exceeded');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('real sandbox terminates background processes after the command', { skip: !sandboxAvailable() && 'bubblewrap unavailable' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-process-test-')); const marker = `peyk-child-${randomUUID()}`;
  try {
    const result = await runSandbox(root, `python3 -c 'import time; time.sleep(30)' ${marker} >/dev/null 2>&1 &`, undefined, { ...COMMAND_LIMITS, timeoutMs: 3000 });
    assert.equal(result.reason, '');
    for (const pid of await readdir('/proc')) if (/^\d+$/.test(pid)) {
      try { assert.equal((await readFile(`/proc/${pid}/cmdline`, 'utf8')).includes(marker), false); }
      catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && (err as NodeJS.ErrnoException).code !== 'EACCES') throw err; }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
