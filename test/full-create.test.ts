import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../server/store/index.ts';
import { createConfigSource, DEFAULTS } from '../server/config/config.ts';
import { createLibrary } from '../server/files/library.ts';
import { r2Location } from '../server/files/r2.ts';
import { createFullBackup } from '../server/transfer/full_create.ts';
import { stageFullBackup } from '../server/transfer/full_stage.ts';
import { applyFullRestore } from '../server/transfer/full_apply.ts';

test('full backup collects Space, projects, settings, secrets, MCP data and an SQLite WAL', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tinywebui-full-create-'));
  const dbPath = join(dir, 'live.db'), store = new Store(dbPath);
  const library = createLibrary({ store, dbPath, config: () => DEFAULTS });
  const mcpData = join(dir, 'mcp');
  try {
    const project = store.projects.create('project', null)!;
    const space = await library.save(Readable.from(['Space bytes']), { projectId: null, name: 'space.txt',
      mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    const projectFile = await library.save(Readable.from(['Project bytes']), { projectId: project.id, name: 'project.txt',
      mime: 'text/plain', kind: 'text', source: 'upload' }, null);
    store.files.setSummary(projectFile.id, 'all', 'Project summary', 'test', null);
    store.db.prepare("INSERT INTO users(id,email,role,status,created_at) VALUES('alice','alice@example.test','admin','approved',1),('bob','bob@example.test','user','approved',1)").run();
    store.db.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES('old-session','alice',1,9999999999999)").run();
    store.db.prepare("INSERT INTO themes(id,user_id,name,css,created_at) VALUES('theme','alice','Theme',':root {}',1)").run();
    store.db.prepare("INSERT INTO memories(id,user_id,content,kind,created_at,updated_at) VALUES('memory','alice','Remember this','episodic',1,1)").run();
    store.chats.create({ id: 'alice-chat', title: 'Alice chat' }, 'alice');
    store.messages.add('alice-chat', { role: 'user', content: 'With image', images: [{ mime: 'image/png', data: 'AAAA' }] });
    const original = Buffer.from('original document bytes');
    const doc = store.documents.add('alice-chat', { filename: 'original.txt', content: 'document text', original });
    store.documents.setSummary(doc.id, 'all', 'Document summary', 'test', 'alice');
    const bobProject = store.projects.create('Bob project', 'bob')!;
    const bobFile = await library.save(Readable.from(['Bob bytes']), { projectId: bobProject.id, name: 'bob.txt',
      mime: 'text/plain', kind: 'text', source: 'upload' }, 'bob');
    const remoteHash = 'a'.repeat(64);
    store.files.add({ projectId: null, name: 'remote.txt', hash: remoteHash, size: 12,
      mime: 'text/plain', kind: 'text', storage: 'r2', source: 'upload' }, null);
    await writeFile(join(library.directory(), remoteHash + '.r2'), 'https://r2.example/bucket');
    const config = join(dir, 'config.json'), secrets = join(dir, 'secrets.json'), mcp = join(dir, 'mcp.json');
    const configText = '{"r2Endpoint":"https://r2.example","r2Bucket":"bucket"}';
    const secretsText = '{"r2AccessKeyId":"test-access","r2SecretAccessKey":"test-secret"}';
    await writeFile(config, configText); await writeFile(secrets, secretsText); await writeFile(mcp, '{"mcpServers":{}}');
    await mkdir(join(mcpData, 'tinycontext', 'models'), { recursive: true });
    await writeFile(join(mcpData, 'tinycontext', 'models', 'downloadable'), 'excluded');
    await writeFile(join(mcpData, 'tinycontext', '.notes-ö'), 'private notes');
    const mcpDb = new DatabaseSync(join(mcpData, 'tinycontext', 'data.db'));
    try {
      mcpDb.exec("PRAGMA journal_mode=WAL; CREATE TABLE data(value TEXT); INSERT INTO data VALUES ('wal data')");
      await writeFile(join(mcpData, 'tinycontext', 'data.db-journal'), '');
      const zip = join(dir, 'backup.zip');
      await createFullBackup(zip, 'password 123', { store, library, app: 'test', paths: { config, secrets, mcp, mcpData } });
      const stage = join(dir, 'stage');
      await stageFullBackup(zip, 'password 123', stage);
      assert.equal(await readFile(join(stage, 'config'), 'utf8'), configText);
      assert.equal(await readFile(join(stage, 'secrets'), 'utf8'), secretsText);
      assert.equal(await readFile(join(stage, 'mcp'), 'utf8'), '{"mcpServers":{}}');
      assert.equal(await readFile(join(stage, 'files', space.hash), 'utf8'), 'Space bytes');
      assert.equal(await readFile(join(stage, 'files', projectFile.hash), 'utf8'), 'Project bytes');
      assert.equal(await readFile(join(stage, 'files', remoteHash + '.r2'), 'utf8'), 'https://r2.example/bucket');
      const restored = new Store(join(stage, 'database'));
      try {
        assert.deepEqual(restored.files.list(null, null).map(file => file.name).sort(), ['remote.txt', 'space.txt']);
        assert.equal(restored.files.list(null, project.id)[0].name, 'project.txt');
      } finally { restored.close(); }
      const restoredMcp = new DatabaseSync(join(stage, 'mcp-data', 'tinycontext', 'data.db'), { readOnly: true });
      try { assert.equal(restoredMcp.prepare('SELECT value FROM data').get()?.value, 'wal data'); }
      finally { restoredMcp.close(); }
      await assert.rejects(readFile(join(stage, 'mcp-data', 'tinycontext', 'models', 'downloadable')));
      await assert.rejects(readFile(join(stage, 'mcp-data', 'tinycontext', 'data.db-journal')));
      assert.equal(await readFile(join(stage, 'mcp-data', 'tinycontext', '.notes-ö'), 'utf8'), 'private notes');
      const target = join(dir, 'second');
      await mkdir(target);
      const paths = { dataDir: target, database: join(target, 'db'), config: join(target, 'config'),
        secrets: join(target, 'secrets'), mcp: join(target, 'mcp.json'),
        files: join(target, 'files'), mcpData: join(target, 'mcp') };
      await writeFile(paths.database, 'old target database');
      const previous = applyFullRestore(stage, paths);
      assert.equal(await readFile(join(previous, 'database', 'db'), 'utf8'), 'old target database');
      const second = new Store(paths.database);
      try {
        const spaceCopy = second.files.list(null, null).find(file => file.name === 'space.txt')!;
        const projectCopy = second.files.list(null, project.id).find(file => file.name === 'project.txt')!;
        const bobCopy = second.files.list('bob', bobProject.id).find(file => file.name === 'bob.txt')!;
        assert.equal(await readFile(join(paths.files, spaceCopy.hash), 'utf8'), 'Space bytes');
        assert.equal(await readFile(join(paths.files, projectCopy.hash), 'utf8'), 'Project bytes');
        assert.equal(await readFile(join(paths.files, bobCopy.hash), 'utf8'), 'Bob bytes');
        assert.equal(second.files.getSummary(projectCopy.id, 'all', null)?.text, 'Project summary');
        assert.equal(second.users.get('alice')?.email, 'alice@example.test');
        assert.equal(second.users.get('bob')?.email, 'bob@example.test');
        assert.equal(second.db.prepare('SELECT count(*) AS n FROM sessions').get()?.n, 0);
        assert.equal(second.db.prepare("SELECT content FROM memories WHERE id='memory'").get()?.content, 'Remember this');
        assert.equal(second.db.prepare("SELECT name FROM themes WHERE id='theme'").get()?.name, 'Theme');
        assert.equal(JSON.parse(second.messages.list('alice-chat')[0].images_json!)[0].data, 'AAAA');
        assert.deepEqual(second.documents.original(doc.id, 'alice'), original);
        assert.equal(second.documents.getSummary(doc.id, 'all', 'alice')?.text, 'Document summary');
        assert.equal(await readFile(paths.secrets, 'utf8'), secretsText);
        const restoredConfig = createConfigSource({ configFile: paths.config, secretsFile: paths.secrets, mcpFile: paths.mcp }).load({ persistSecret: false });
        assert.equal(restoredConfig.r2Endpoint, 'https://r2.example');
        assert.equal(restoredConfig.r2Bucket, 'bucket');
        assert.equal(restoredConfig.r2AccessKeyId, 'test-access');
        assert.equal(restoredConfig.r2SecretAccessKey, 'test-secret');
        const expectedLocation = r2Location({ endpoint: restoredConfig.r2Endpoint, bucket: restoredConfig.r2Bucket,
          accessKeyId: restoredConfig.r2AccessKeyId, secretAccessKey: restoredConfig.r2SecretAccessKey });
        assert.equal(await readFile(join(paths.files, remoteHash + '.r2'), 'utf8'), expectedLocation);
      } finally { second.close(); }
    } finally { mcpDb.close(); }
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});
