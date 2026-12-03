import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store/index.ts';
import { createLibrary } from '../server/files/library.ts';
import { DEFAULTS } from '../server/config/config.ts';
import { callCommand } from '../server/tools/command_tool.ts';
import { fileRoutes } from '../server/routes/files.ts';
import { callFileTool } from '../server/tools/file_tools.ts';

test('command edits retain versions, prune, restore, and retain their blobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-versions-')), store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(root, 'db'), config: () => DEFAULTS });
  try {
    const chat = store.chats.create({}, null)!;
    const file = await library.save(Readable.from(['original']), { projectId: null, chatId: chat.id, name: 'guide.html', mime: 'text/html', kind: 'text', source: 'upload' }, null);
    let output = 'edit 1';
    const execute = async (work: string) => { await writeFile(join(work, 'out', 'guide.html'), output); return { stdout: '', stderr: '', reason: '', code: 0 }; };
    const ctx = { store, chatId: chat.id, userId: null, library, fileMaxMb: 10, budget: 8000, unattended: false, askUser: null, attachImage: () => {}, execute };
    assert.match(await callCommand({ command: 'edit' }, ctx), /updated .*version 2; previous kept/);
    assert.equal(store.files.list(null, null)[0].id, file.id);
    assert.equal(store.files.getPage(file.id, 1, null)?.text, 'edit 1');
    assert.equal(store.files.unreferencedBlobs().some(b => b.hash === file.hash), false);
    assert.ok(store.files.usage(null)[0].bytes >= 14);
    output = 'original'; assert.match(await callCommand({ command: 'edit' }, ctx), /updated/);
    const same = await library.replaceText(Buffer.from(output), file.id, null, store.files.get(file.id, null)!.hash);
    assert.equal(same.unchanged, true); assert.equal(store.files.versions(file.id, null).length, 3);
    for (let i = 2; i <= 6; i++) { output = `edit ${i}`; assert.match(await callCommand({ command: 'edit' }, ctx), /updated/); }
    const versions = store.files.versions(file.id, null);
    assert.equal(versions.length, 6); assert.equal(versions[0].version, 8); assert.equal(versions.at(-1)?.version, 3);
    const previous = versions[1];
    const restored = await library.restoreVersion(file.id, undefined, null);
    assert.equal(restored.file.hash, previous.hash); assert.equal(store.files.getPage(file.id, 1, null)?.text, 'edit 5');
    const undone = await library.restoreVersion(file.id, undefined, null);
    assert.equal(undone.file.hash, versions[0].hash); assert.equal(store.files.getPage(file.id, 1, null)?.text, 'edit 6');
    await assert.rejects(library.restoreVersion(file.id, 1, null), /Available earlier versions/);
    await library.remove(file.id, null);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM file_versions WHERE file_id=?').get(file.id)?.n, 0);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('content collisions leave the target intact and restore tool reports versions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'peyk-versions-conflict-')), store = new Store(':memory:');
  const library = createLibrary({ store, dbPath: join(root, 'db'), config: () => DEFAULTS });
  try {
    const chat = store.chats.create({}, null)!;
    const save = (name: string, content: string) => library.save(Readable.from([content]), { projectId: null, chatId: chat.id, name, mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    const file = await save('target.txt', 'first'), other = await save('other.txt', 'second');
    const execute = async (work: string) => { await writeFile(join(work, 'out', 'target.txt'), 'second'); return { stdout: '', stderr: '', reason: '', code: 0 }; };
    const ctx = { store, chatId: chat.id, userId: null, library, fileMaxMb: 10, budget: 8000, unattended: false, askUser: null, attachImage: () => {}, execute };
    assert.match(await callCommand({ command: 'edit' }, ctx), /identical content already exists as other\.txt.*target\.txt was not changed/);
    assert.equal(store.files.get(file.id, null)?.hash, file.hash);
    await library.replaceText(Buffer.from('third'), file.id, null, file.hash);
    await library.replaceText(Buffer.from('fourth'), file.id, null, store.files.get(file.id, null)!.hash);
    await save('duplicate.txt', 'first');
    await assert.rejects(library.restoreVersion(file.id, 1, null), /identical content already exists as duplicate\.txt/);
    const toolCtx = { ...ctx, retrieval: {} as never, processing: {} as never };
    assert.match(await callFileTool('list_files', {}, toolCtx), /versions: 2/);
    assert.match(await callFileTool('restore_file_version', { file_id: file.id }, toolCtx), /version 4; previous kept/);
    assert.match(await callFileTool('restore_file_version', { file_id: file.id, version: 999 }, toolCtx), /Available earlier versions/);
    assert.equal(store.files.get(other.id, null)?.hash, other.hash);
  } finally { store.close(); await rm(root, { recursive: true, force: true }); }
});

test('versions routes hide another user’s file', async () => {
  const store = new Store(':memory:');
  try {
    store.db.exec("INSERT INTO users(id,created_at) VALUES('a',1),('b',1)");
    const file = store.files.add({ projectId: null, name: 'secret.txt', mime: 'text/plain', kind: 'text', hash: 'a'.repeat(64), size: 3, storage: 'local', source: 'upload' }, 'a').file;
    const library = createLibrary({ store, dbPath: ':memory:', config: () => DEFAULTS });
    const routes = fileRoutes({ store, library, config: () => DEFAULTS, fileProcessing: {} as never });
    for (const [method, path] of [['GET', `/api/files/${file.id}/versions`], ['GET', `/api/files/${file.id}/versions/1/content`], ['POST', `/api/files/${file.id}/versions/1/restore`]]) {
      const route = routes.find(r => r.method === method && r.path.test(path))!;
      const match = route.path.exec(path)!;
      await assert.rejects(async () => route.handle({ auth: { userId: 'b' }, params: match.slice(1), url: new URL(`http://localhost${path}`) } as never), { status: 404 });
    }
  } finally { store.close(); }
});
