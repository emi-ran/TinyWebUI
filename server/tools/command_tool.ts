import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, lstat, rm, utimes, readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { fileKind, validFileName, versionableText } from '../../shared/files.ts';
import { visibleFiles } from './file_tools.ts';
import { COMMAND_LIMITS, FairCommandQueue, runSandbox } from './command_runner.ts';
import type { Library } from '../files/library.ts';
import type { ToolArgs, ToolContext, ToolDef } from './types.ts';

export const RUN_COMMAND = 'run_command';
export const commandToolDef = (): ToolDef => ({ type: 'function', function: { name: RUN_COMMAND, description: 'Run a command in the isolated chat workspace. Read in/ and write deliverables into out/. To edit an existing project text file (html, md, code), write the full new version into out/ under the same name: the file is updated in place, its link stays and the previous version is kept (restore_file_version undoes it); a different name creates a new file. For Chromium use the peyk_browser Python helper.', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } });
const gate = new FairCommandQueue(COMMAND_LIMITS.concurrency);
const chats = new Map<string, Promise<void>>();
// Image syntax makes the chat show the picture itself instead of a link.
const link = (name: string, id: string) => `${name} (id ${id}; link: ${/\.(png|jpe?g|gif|webp)$/i.test(name) ? '!' : ''}[${name.replace(/[\[\]]/g, '')}](/api/files/${id}/content?raw=1))`;
export const validChatId = (id: string): boolean => /^[\w.-]{1,64}$/.test(id) && id !== '.' && id !== '..';
export const workRoot = (library: Library): string => join(library.directory(), 'work');
export const workPath = (library: Library, id: string): string => { if (!validChatId(id)) throw new Error('Invalid chat id'); return join(workRoot(library), id); };

async function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = chats.get(id) ?? Promise.resolve(); let release!: () => void;
  const current = new Promise<void>(resolve => { release = resolve; }); chats.set(id, current);
  await previous;
  try { return await fn(); } finally { release(); if (chats.get(id) === current) chats.delete(id); }
}
export async function deleteWork(library: Library, id: string): Promise<void> {
  if (!validChatId(id)) return;
  await serial(id, async () => { await rm(workPath(library, id), { recursive: true, force: true }); });
}
export async function cleanStaleWork(library: Library, now = Date.now()): Promise<void> {
  const root = workRoot(library); let entries;
  try { entries = await readdir(root, { withFileTypes: true }); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
  for (const entry of entries) if (entry.isDirectory() && validChatId(entry.name)) {
    const stat = await lstat(join(root, entry.name));
    if (now - stat.mtimeMs > COMMAND_LIMITS.staleMs) await deleteWork(library, entry.name);
  }
}
async function scan(dir: string, depth = 0): Promise<{ path: string; name: string; size: number }[]> {
  if (depth > 16) throw new Error('Directory nesting limit exceeded');
  const result: { path: string; name: string; size: number }[] = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name), stat = await lstat(path);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) result.push(...await scan(path, depth + 1));
    else if (stat.isFile()) result.push({ path, name: item.name, size: stat.size });
    if (result.length > 10000) throw new Error('Too many workspace files');
  }
  return result;
}
async function digestFile(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
const mimeFor = (name: string): string => ({ '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.txt': 'text/plain', '.csv': 'text/csv', '.json': 'application/json', '.html': 'text/html', '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } as Record<string, string>)[extname(name).toLowerCase()] || 'application/octet-stream';

export async function callCommand(args: ToolArgs, ctx: ToolContext & { library: Library; fileMaxMb: number; commandMemoryMb?: number; allowed?: () => boolean; execute?: typeof runSandbox }): Promise<string> {
  if (!validChatId(ctx.chatId) || typeof args.command !== 'string' || !args.command.trim()) return 'Error: valid chat id and command are required.';
  const owner = ctx.store.chats.get(ctx.chatId, ctx.userId ?? null);
  if (!owner) return 'Error: chat is not accessible.';
  return serial(ctx.chatId, () => gate.run(owner.user_id, async () => {
    if (ctx.allowed && !ctx.allowed()) return 'Error: command tool is not available.';
    const scope = visibleFiles(ctx.store, ctx.chatId, ctx.userId); if (!scope) return 'Error: chat is not accessible.';
    const work = workPath(ctx.library, ctx.chatId), input = join(work, 'in'), output = join(work, 'out');
    const saved: string[] = [];
    try {
      await mkdir(work, { recursive: true, mode: 0o700 });
      await utimes(work, new Date(), new Date());
      // Never trust directory entries left by code in a previous run.
      await rm(input, { recursive: true, force: true });
      for (const name of ['out', 'home']) { const p = join(work, name); try { if (!(await lstat(p)).isDirectory()) await rm(p, { recursive: true, force: true }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
      await mkdir(input, { recursive: true }); await mkdir(output, { recursive: true }); await mkdir(join(work, 'home'), { recursive: true });
      let total = 0, sequence = 0; const used = new Set<string>();
      for (const file of scope.files) {
        total += file.size; if (total > COMMAND_LIMITS.inputBytes) throw new Error('Input size limit exceeded');
        const safe = validFileName(file.name) ? file.name.slice(0, 220) : 'file';
        const name = `${++sequence}-${safe}`; if (used.has(name)) continue; used.add(name);
        await pipeline(await ctx.library.open(file.hash), createWriteStream(join(input, name), { flags: 'wx' }), { signal: ctx.signal });
      }
      const before = new Map<string, string>();
      for (const file of await scan(output)) if (file.size <= ctx.fileMaxMb * 1024 * 1024) before.set(file.path, await digestFile(file.path));
      const browserDirs = ['.browser-profiles', '.browser-cache'].map(name => join(work, name));
      for (const dir of browserDirs) await rm(dir, { recursive: true, force: true });
      if (ctx.allowed && !ctx.allowed()) return 'Error: command tool is not available.';
      let result;
      try { result = await (ctx.execute ?? runSandbox)(work, args.command, ctx.signal, { ...COMMAND_LIMITS, memoryBytes: ctx.commandMemoryMb === undefined ? COMMAND_LIMITS.memoryBytes : ctx.commandMemoryMb * 1024 * 1024 }); }
      finally { for (const dir of browserDirs) await rm(dir, { recursive: true, force: true }); }
      let all;
      try { all = await scan(work); }
      catch { await rm(work, { recursive: true, force: true }); return 'Error: workspace cannot be safely scanned; workspace removed.'; }
      if (all.reduce((sum, f) => sum + f.size, 0) > COMMAND_LIMITS.diskBytes) { await rm(work, { recursive: true, force: true }); return 'Error: workspace disk limit exceeded; workspace removed.'; }
      if (result.reason) return `Error: ${result.reason}.\n${result.stderr}`;
      const outputStat = await lstat(output);
      if (!outputStat.isDirectory() || outputStat.isSymbolicLink()) return 'Error: output directory was replaced; no files saved.';
      const after = await scan(output); if (after.length > COMMAND_LIMITS.outputFiles) return 'Error: output file count limit exceeded.';
      if (after.some(file => !validFileName(file.name) || file.size > ctx.fileMaxMb * 1024 * 1024)) return 'Error: invalid output name or file exceeds fileMaxMb.';
      const projectId = scope.project?.id ?? null;
      for (const file of after) {
        const hash = await digestFile(file.path); if (before.get(file.path) === hash) continue;
        const visible = visibleFiles(ctx.store, ctx.chatId, ctx.userId); if (!visible) return 'Error: chat is no longer accessible.';
        const existing = ctx.store.files.list(scope.chat.user_id, projectId);
        const target = existing.find(f => f.name.toLowerCase() === file.name.toLowerCase() && visible.files.some(v => v.id === f.id));
        if (target && versionableText(target)) {
          if (target.hash === hash) { saved.push(`unchanged ${link(target.name, target.id)}`); continue; }
          const duplicate = existing.find(f => f.id !== target.id && f.hash === hash);
          if (duplicate) { saved.push(`identical content already exists as ${link(duplicate.name, duplicate.id)}; ${target.name} was not changed`); continue; }
          const bytes = await readFile(file.path);
          try { new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { saved.push(`Error: ${target.name} is not valid UTF-8; file was not changed`); continue; }
          const updated = await ctx.library.replaceText(bytes, target.id, scope.chat.user_id, target.hash, ctx.signal, () => !!visibleFiles(ctx.store, ctx.chatId, ctx.userId)?.files.some(f => f.id === target.id));
          saved.push(`updated ${link(updated.file.name, updated.file.id)} (version ${updated.version}; previous kept)`); continue;
        }
        const same = existing.find(f => f.hash === hash);
        if (same) { saved.push(`unchanged ${link(same.name, same.id)}`); continue; }
        const names = new Set(existing.map(f => f.name.toLowerCase())), ext = extname(file.name), stem = basename(file.name, ext); let name = file.name, i = 2;
        while (names.has(name.toLowerCase())) name = `${stem} (${i++})${ext}`;
        const mime = mimeFor(name);
        const item = await ctx.library.save(createReadStream(file.path), { projectId, chatId: scope.chat.id, name, mime, kind: fileKind(mime, name), source: 'model' }, scope.chat.user_id, ctx.signal);
        saved.push(`created ${link(item.name, item.id)}`);
      }
      await utimes(work, new Date(), new Date());
      return `Exit code: ${result.code}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}\nSaved files (they are in the user's Files library; to offer one in your answer paste its markdown link exactly as given, never a path like out/x.pdf): ${saved.join(', ') || '(none)'}`;
    } catch (error) { return `Error: command workspace failed: ${error instanceof Error ? error.message : 'unknown error'}${saved.length ? `; already saved: ${saved.join(', ')}` : ''}`; }
  }));
}
