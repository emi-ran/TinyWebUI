import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCHEMA } from '../server/store/schema.ts';
import { Store, SCHEMA_VERSION } from '../server/store/index.ts';
import { DEFAULTS, publicConfig, redactSecrets } from '../server/config/config.ts';
import { extractSecrets } from '../server/config/secrets.ts';
import { documentConnection } from '../server/files/library.ts';

test('schema 20 folder rows and old documents migrate without losing data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-schema20-'));
  const path = join(dir, 'old.db');
  const db = new DatabaseSync(path);
  try {
  db.exec(SCHEMA);
  db.exec(`
    ALTER TABLE chats ADD COLUMN user_id TEXT;
    ALTER TABLE folders ADD COLUMN prompt TEXT NOT NULL DEFAULT '';
    INSERT INTO folders(name,user_id,created_at,prompt) VALUES('one',NULL,1,''),('one',NULL,2,'keep');
    INSERT INTO chats(id,title,created_at,updated_at,folder,user_id) VALUES('chat','title',1,1,'missing',NULL);
    INSERT INTO documents(id,chat_id,filename,char_len,created_at,content) VALUES('doc','chat','file',4,1,'text');
    INSERT INTO memories(id,user_id,content,kind,created_at,updated_at) VALUES('mem',NULL,'memory','profile',1,1);
    PRAGMA user_version=20;`);
  db.close();
  const store = new Store(path);
  try {
    assert.equal(store.migratedFrom,20);
    assert.equal(store.schemaVersion(),SCHEMA_VERSION);
    const folders=store.db.prepare('SELECT name,id,prompt,memory_mode FROM folders ORDER BY name').all();
    assert.equal(folders.length,2);
    assert.equal(folders[1].prompt,'keep');
    assert.ok(folders.every(f=>typeof f.id==='string' && f.id && f.memory_mode==='shared'));
    assert.equal(store.db.prepare('SELECT content FROM documents').get()!.content,'text');
    assert.equal(store.db.prepare('SELECT content FROM memories').get()!.content,'memory');
  } finally { store.close(); }
  } finally {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir,{recursive:true,force:true});
  }
});

test('schema 21 migrates to the current one with data intact and the next open is a no-op', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tinywebui-schema21-')), path = join(dir, 'old.db');
  try {
    const seed = new Store(path);
    const chat = seed.chats.create({ id: 'chat' }, null)!;
    const doc = seed.documents.add(chat.id, { filename: 'old.txt', content: 'legacy text' });
    const file = seed.files.add({ projectId: null, name: 'a.txt', mime: 'text/plain', kind: 'text', hash: 'a'.repeat(64), size: 4, storage: 'local', source: 'upload' }, null).file;
    seed.files.upsertPage(file.id, { page: 1, status: 'text', text: 'kept page' }, null);
    seed.close();
    const old = new DatabaseSync(path);
    old.exec('DROP TABLE document_summaries; DROP TABLE pending_chat_documents; PRAGMA user_version=21'); old.close();
    const migrated = new Store(path);
    assert.equal(migrated.migratedFrom, 21); assert.equal(migrated.schemaVersion(), SCHEMA_VERSION);
    assert.equal(migrated.documents.get(doc.id, null)?.content, 'legacy text');
    assert.equal(migrated.files.getPage(file.id, 1, null)?.text, 'kept page');
    assert.equal(migrated.documents.setSummary(doc.id, 's', 'summary', 'model', null), true);
    migrated.close();
    const again = new Store(path);
    try {
      assert.equal(again.migratedFrom, SCHEMA_VERSION); assert.equal(again.schemaVersion(), SCHEMA_VERSION);
      assert.equal(again.documents.getSummary(doc.id, 's', null)?.text, 'summary');
    } finally { again.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('project files are scoped, deduplicated and remove their page index', () => {
  const store = new Store(':memory:');
  try {
    store.db.prepare("INSERT INTO users(id,created_at) VALUES('a',1),('b',1)").run();
    const project=store.projects.create('project','a')!;
    const input={projectId:project.id,name:'one.pdf',mime:'application/pdf',kind:'pdf' as const,hash:'a'.repeat(64),size:42,storage:'local' as const,source:'upload' as const};
    const first=store.files.add(input,'a');
    assert.equal(store.files.add(input,'a').file.id,first.file.id);
    assert.equal(store.files.get(first.file.id,'b'),null);
    assert.throws(()=>store.files.add(input,'b'),/Project not found/);
    const chat=store.chats.create({},'a')!;
    store.chats.organize(chat.id,{folder:'project'},'a');
    assert.equal(store.projects.update(project.id,{name:'renamed',memoryMode:'isolated'},'a')!.name,'renamed');
    assert.equal(store.chats.get(chat.id,'a')!.folder,'renamed');
    store.db.prepare("INSERT INTO memories(id,user_id,project_id,content,kind,created_at,updated_at) VALUES('isolated','a',?,'private','episodic',1,1)").run(project.id);
    store.files.upsertPage(first.file.id,{page:1,text:'unique evidence',status:'text',text_source:'layer'},'a');
    store.files.upsertPage(first.file.id,{page:1,status:'read'},'a');
    assert.equal(store.files.searchPages('evidence','a').length,1);
    assert.equal(store.files.searchPages('evidence','b').length,0);
    store.files.addRead(first.file.id,'reader',{input_tokens:5,output_tokens:2},'a');
    assert.equal(store.files.usage('a')[0].bytes,42);
    assert.equal(store.projects.delete(project.id,'delete','a'),true);
    assert.equal(store.chats.get(chat.id,'a')!.folder,null);
    assert.equal(store.memories.get('isolated','a'),null);
    assert.equal(store.files.readTotals('a')[0].inputTokens,5);
    assert.equal(store.db.prepare('SELECT count(*) n FROM file_pages_fts').get()!.n,0);
    assert.equal(store.files.unreferencedBlobs().length,1);
    const other=store.projects.create('second','a')!;
    const moved=store.files.add({...input,projectId:other.id,hash:'b'.repeat(64)},'a').file;
    assert.equal(store.projects.delete(other.id,'move','a'),true);
    assert.equal(store.files.get(moved.id,'a')!.project_id,null);
  } finally { store.close(); }
});

test('new secret settings are redacted and document fallback is origin bound', () => {
  const value='example-value-only';
  const cfg={...DEFAULTS,r2AccessKeyId:value,r2SecretAccessKey:value,documentModelApiKey:value};
  const pub=publicConfig(cfg);
  assert.equal('r2AccessKeyId' in pub,false);
  assert.equal('r2SecretAccessKey' in pub,false);
  assert.equal('documentModelApiKey' in pub,false);
  assert.equal(redactSecrets({documentModelApiKey:value}).documentModelApiKey,true);
  assert.deepEqual(extractSecrets({r2SecretAccessKey:value}).shape,{});
  assert.equal(documentConnection({...DEFAULTS,baseUrl:'https://one.example/v1',apiKey:value,documentModelBaseUrl:'https://other.example/v1'}).apiKey,'');
});

for (const path of ['move', 'delete project'] as const) {
  test(`${path} merges a duplicate into Space, preserving contents and references`, () => {
    const store = new Store(':memory:');
    try {
      store.db.prepare("INSERT INTO users(id,created_at) VALUES('a',1),('b',1)").run();
      const project = store.projects.create('project','a')!;
      const input = {name:'x.pdf',mime:'application/pdf',kind:'pdf' as const,hash:'f'.repeat(64),size:100,storage:'local' as const,source:'upload' as const};
      const survivor = store.files.add({...input,projectId:null},'a').file;
      const source = store.files.add({...input,projectId:project.id},'a').file;
      const other = store.files.add({...input,projectId:null},'b').file;
      store.files.set(survivor.id,{status:'processing',page_count:2,read_mode:'paused',outline_json:'{"old":true}'},'a');
      store.files.set(source.id,{status:'ready',page_count:3,read_mode:'all',outline_json:'{"new":true}'},'a');
      store.files.putBlob({hash:'e'.repeat(64),size:9,storage:'local'});
      store.files.upsertPage(survivor.id,{page:1,status:'pending'},'a');
      store.files.upsertPage(survivor.id,{page:2,status:'text',text:'survivor text'},'a');
      store.files.upsertPage(source.id,{page:1,status:'read',text:'recovered text',text_source:'model',image_hash:'e'.repeat(64)},'a');
      store.files.upsertPage(source.id,{page:2,status:'read',text:'duplicate text'},'a');
      store.files.upsertPage(source.id,{page:3,status:'text',text:'extra text'},'a');
      store.files.setSummary(survivor.id,'shared','survivor summary',null,'a');
      store.files.setSummary(source.id,'shared','duplicate summary',null,'a');
      store.files.setSummary(source.id,'extra','extra summary','model','a');
      store.files.addRead(source.id,'model',{input_tokens:7},'a');
      const chat = store.chats.create({},'a')!;
      const doc = store.documents.add(chat.id,{filename:'x',content:'body'});
      store.db.prepare('UPDATE documents SET file_id=? WHERE id=?').run(source.id,doc.id);
      if (path === 'move') assert.equal(store.files.move(source.id,null,'a'),true);
      else assert.equal(store.projects.delete(project.id,'move','a'),true);
      assert.equal(store.files.get(source.id,'a'),null);
      const merged = store.files.get(survivor.id,'a')!;
      assert.equal(merged.status,'ready');
      assert.equal(merged.page_count,3);
      assert.equal(merged.read_mode,'all');
      assert.equal(merged.outline_json,'{"new":true}');
      assert.deepEqual(store.files.pageStatuses(survivor.id,'a').map(p=>[p.page,p.text,p.status,p.image_hash]),[
        [1,'recovered text','read','e'.repeat(64)],[2,'survivor text','text',null],[3,'extra text','text',null]
      ]);
      assert.equal(store.files.getSummary(survivor.id,'shared','a')!.text,'survivor summary');
      assert.equal(store.files.getSummary(survivor.id,'extra','a')!.text,'extra summary');
      assert.equal(store.db.prepare('SELECT file_id FROM documents WHERE id=?').get(doc.id)!.file_id,survivor.id);
      assert.equal(store.db.prepare('SELECT file_id FROM file_reads').get()!.file_id,survivor.id);
      assert.equal(store.files.searchPages('recovered','a').length,1);
      assert.equal(store.files.searchPages('duplicate','a').length,0);
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM file_pages_fts').get()!.n,3);
      assert.ok(store.files.get(other.id,'b'));
    } finally { store.close(); }
  });
}

test('a failed duplicate merge rolls back pages and references', () => {
  const store = new Store(':memory:');
  try {
    const project=store.projects.create('project',null)!;
    const input={name:'x',mime:'text/plain',kind:'text' as const,hash:'c'.repeat(64),size:1,storage:'local' as const,source:'upload' as const};
    const survivor=store.files.add({...input,projectId:null},null).file;
    const source=store.files.add({...input,projectId:project.id},null).file;
    store.files.upsertPage(source.id,{page:1,status:'text',text:'retained'},null);
    store.db.exec("CREATE TRIGGER fail_merge BEFORE UPDATE ON file_reads BEGIN SELECT RAISE(ABORT,'stop merge'); END");
    store.files.addRead(source.id,'model',{},null);
    assert.throws(()=>store.files.move(source.id,null,null),/stop merge/);
    assert.ok(store.files.get(source.id,null));
    assert.equal(store.files.pageStatuses(survivor.id,null).length,0);
    assert.equal(store.files.searchPages('retained',null)[0].file_id,source.id);
  } finally { store.close(); }
});
