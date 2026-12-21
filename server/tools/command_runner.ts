import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';

// Central limits, also injectable by the runner's tests.
export const COMMAND_LIMITS = Object.freeze({ memoryBytes: 2048 * 1024 * 1024, timeoutMs: 120_000, outputBytes: 32 * 1024, concurrency: 2, diskBytes: 200 * 1024 * 1024, inputBytes: 100 * 1024 * 1024, outputFiles: 100, staleMs: 7 * 86400_000 });

export class FairCommandQueue {
  private active = 0;
  private owners = new Set<string | null>();
  private waiting: { owner: string | null; start: () => void }[] = [];
  constructor(privateLimit: number) { this.limit = privateLimit; }
  private limit: number;
  private drain(): void {
    while (this.active < this.limit) {
      const index = this.waiting.findIndex(item => !this.owners.has(item.owner));
      if (index < 0) return;
      const [item] = this.waiting.splice(index, 1);
      this.active++; this.owners.add(item.owner); item.start();
    }
  }
  async run<T>(owner: string | null, fn: () => Promise<T>): Promise<T> {
    await new Promise<void>(resolve => { this.waiting.push({ owner, start: resolve }); this.drain(); });
    try { return await fn(); } finally { this.active--; this.owners.delete(owner); this.drain(); }
  }
}

const readOnlyPaths = ['/usr', '/bin', '/lib', '/lib64', '/opt/pylibs', '/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', '/etc/ssl/certs', '/etc/ssl/openssl.cnf', '/etc/alternatives', '/etc/localtime', '/etc/chromium.d'];
function canonical(path: string): string {
  let existing = resolve(path); const suffix: string[] = [];
  while (!existsSync(existing)) { const parent = dirname(existing); if (parent === existing) break; suffix.unshift(existing.slice(parent.length + (parent.endsWith(sep) ? 0 : 1))); existing = parent; }
  return resolve(realpathSync(existing), ...suffix);
}
export function sandboxAvailable(protectedPaths: (string | null | undefined)[] = []): boolean {
  if (process.platform !== 'linux') return false;
  try {
    const mounts = readOnlyPaths.filter(existsSync).map(canonical);
    if (protectedPaths.filter((p): p is string => !!p && p !== ':memory:').some(path => {
      const target = canonical(path);
      return mounts.some(mount => target === mount || target.startsWith(mount + sep) || mount.startsWith(target + sep));
    })) return false;
  } catch { return false; }
  const probe = spawnSync('bwrap', sandboxArgs('/tmp', 'true'), { timeout: 5000, stdio: 'ignore' });
  return probe.status === 0;
}

// Read the host process tree, including children which start their own sessions.
export function memoryBytes(status: string, rollup?: string): number {
  const pss = rollup && /^Pss:\s*(\d+)/m.exec(rollup);
  return Number(pss?.[1] ?? /^VmRSS:\s*(\d+)/m.exec(status)?.[1] ?? 0) * 1024;
}
export function treePss(root: number): number {
  const entries = new Map<number, { parent: number; status: string }>();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const status = readFileSync(`/proc/${name}/status`, 'utf8');
      const parent = Number(/^PPid:\s*(\d+)/m.exec(status)?.[1]);
      entries.set(Number(name), { parent, status });
    } catch { /* processes exit while /proc is sampled */ }
  }
  const descendants = new Set([root]); let changed = true;
  while (changed) { changed = false; for (const [pid, p] of entries) if (!descendants.has(pid) && descendants.has(p.parent)) { descendants.add(pid); changed = true; } }
  let total = 0;
  for (const pid of descendants) {
    const entry = entries.get(pid); if (!entry) continue;
    let rollup: string | undefined;
    try { rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'); } catch { /* RSS fallback */ }
    total += memoryBytes(entry.status, rollup);
  }
  return total;
}

export function sandboxArgs(work: string, command: string): string[] {
  const args = ['--unshare-user', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--die-with-parent', '--new-session', '--dir', '/opt'];
  for (const path of ['/usr', '/bin', '/lib', '/lib64', '/opt/pylibs']) if (existsSync(path)) args.push('--ro-bind', path, path);
  args.push('--dir', '/etc');
  args.push('--dir', '/etc/ssl');
  for (const path of ['/etc/resolv.conf', '/etc/hosts', '/etc/nsswitch.conf', '/etc/ssl/certs', '/etc/ssl/openssl.cnf', '/etc/alternatives', '/etc/localtime', '/etc/chromium.d']) if (existsSync(path)) args.push('--ro-bind', path, path);
  return [...args, '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev', '--bind', work, '/work', '--chdir', '/work', '--clearenv', '--setenv', 'PATH', '/opt/pylibs/bin:/work/home/.local/bin:/usr/local/bin:/usr/bin:/bin', '--setenv', 'HOME', '/work/home', '--setenv', 'PYTHONUSERBASE', '/work/home/.local', '--setenv', 'PYTHONPATH', '/opt/pylibs', '--setenv', 'XDG_CACHE_HOME', '/work/.browser-cache', '--', '/bin/sh', '-c', command];
}

export async function runSandbox(work: string, command: string, signal?: AbortSignal, limits: typeof COMMAND_LIMITS = COMMAND_LIMITS, spawnProcess: typeof spawn = spawn, measure: typeof treePss = treePss): Promise<{ stdout: string; stderr: string; reason: string; code: number | null }> {
  return new Promise(resolve => {
    const child = spawnProcess('bwrap', sandboxArgs(work, command), { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), outCut = false, errCut = false, reason = '';
    const append = (old: Buffer, chunk: Buffer, isOut: boolean) => { const cut = old.length + chunk.length > limits.outputBytes; if (isOut) outCut ||= cut; else errCut ||= cut; return Buffer.concat([old, chunk.subarray(0, Math.max(0, limits.outputBytes - old.length))]); };
    child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk, true); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk, false); });
    const kill = (why: string) => { if (reason) return; reason = why; if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } } else child.kill('SIGKILL'); };
    const timer = setTimeout(() => kill('time limit exceeded'), limits.timeoutMs);
    const monitor = setInterval(() => {
      try { if (child.pid && measure(child.pid) > limits.memoryBytes) kill('memory limit exceeded'); }
      catch { kill('memory monitor unavailable'); }
    }, 200);
    const abort = () => kill('cancelled'); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    child.on('error', () => { reason ||= 'sandbox unavailable'; });
    child.on('close', code => { clearTimeout(timer); clearInterval(monitor); signal?.removeEventListener('abort', abort); resolve({ stdout: stdout.toString('utf8') + (outCut ? '\n[truncated]' : ''), stderr: stderr.toString('utf8') + (errCut ? '\n[truncated]' : ''), reason, code }); });
  });
}
