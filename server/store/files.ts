import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { ftsQuery, ownerOf, scope, type Scope } from './scope.ts';
import { parseColumn } from './wire.ts';
import type { FileKind, FileSource, FileStatus, PageStatus, ReadMode } from '../../shared/files.ts';
import { CORPUS, type EmbeddingStore } from './embeddings.ts';
import type { DocumentStore } from './documents.ts';
import type { MessageStore } from './messages.ts';
import { fileExtension } from '../../shared/files.ts';

export interface BlobRow { hash: string; size: number; storage: 'local' | 'r2'; created_at: number }
export interface FileVersionRow { version: number; hash: string; size: number; created_at: number; current: boolean }
export const FILE_VERSION_LIMIT = 5;
export interface FileRow {
  id: string; user_id: string | null; project_id: string | null; name: string; mime: string; kind: FileKind;
  hash: string; original_hash: string | null; source: FileSource; chat_id: string | null; status: FileStatus;
  error: string | null; page_count: number | null; read_mode: ReadMode | null; outline_json: string | null;
  created_at: number; updated_at: number; size: number; storage: 'local' | 'r2';
}
export interface PageRow {
  id: number; file_id: string; page: number; text: string; text_source: 'layer' | 'model' | null;
  status: PageStatus; image_hash: string | null; model: string | null; error: string | null; updated_at: number;
}
export interface SummaryRow { file_id: string; section: string; text: string; model: string | null; created_at: number }
export type FilePatch = Partial<Pick<FileRow, 'name' | 'status' | 'error' | 'page_count' | 'read_mode' | 'outline_json'>>;
export type PageInput = Pick<PageRow, 'page' | 'status'> & Partial<Pick<PageRow, 'text' | 'text_source' | 'image_hash' | 'model' | 'error'>>;
export interface NewFile { id?: string; projectId: string | null; name: string; mime: string; kind: FileKind; hash: string; size: number; storage: 'local' | 'r2'; source: FileSource; chatId?: string | null }

// A completed result is more useful than a failed or still-running attempt.
const STATUS_RANK: Record<FileStatus, number> = { failed: 0, stored: 1, processing: 2, awaiting_choice: 3, partial: 4, ready: 5 };
const MODE_RANK: Record<ReadMode, number> = { paused: 0, on_demand: 1, all: 2 };

export class FileStore {
  db: DatabaseSync;
  projectExists: (id: string, userId: Scope) => boolean;
  embeddings: EmbeddingStore;
  documents: DocumentStore;
  messages: MessageStore;
  constructor(db: DatabaseSync, projectExists: (id: string, userId: Scope) => boolean, embeddings: EmbeddingStore, documents: DocumentStore, messages: MessageStore) {
    this.db = db; this.projectExists = projectExists; this.embeddings = embeddings; this.documents = documents; this.messages = messages;
  }
  claimUnowned(userId: string): void { this.db.prepare('UPDATE files SET user_id = ? WHERE user_id IS NULL').run(userId); }
  add(input: NewFile, userId: Scope): { file: FileRow; existing: boolean } {
    const owner = ownerOf(userId); scope(userId);
    if (input.projectId !== null && !this.projectExists(input.projectId, owner)) throw new Error('Project not found');
    this.db.exec('SAVEPOINT add_file');
    try {
      const existing = this.db.prepare('SELECT id FROM files WHERE user_id IS ? AND project_id IS ? AND hash = ?').get(owner, input.projectId, input.hash) as { id: string } | undefined;
      if (existing) { this.db.exec('RELEASE add_file'); return { file: this.get(existing.id, owner)!, existing: true }; }
      const now = Date.now(), id = input.id ?? randomUUID();
      this.db.prepare('INSERT OR IGNORE INTO file_blobs(hash,size,storage,created_at) VALUES(?,?,?,?)').run(input.hash, input.size, input.storage, now);
      this.db.prepare(`INSERT INTO files(id,user_id,project_id,name,mime,kind,hash,source,chat_id,status,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,'stored',?,?)`).run(id, owner, input.projectId, input.name, input.mime, input.kind, input.hash, input.source, input.chatId ?? null, now, now);
      this.db.exec('RELEASE add_file');
      return { file: this.get(id, owner)!, existing: false };
    } catch (err) { this.db.exec('ROLLBACK TO add_file'); this.db.exec('RELEASE add_file'); throw err; }
  }
  get(id: string, userId: Scope): FileRow | null {
    const s = scope(userId, 'f.user_id');
    return this.db.prepare(`SELECT f.*, b.size, b.storage FROM files f JOIN file_blobs b ON b.hash=f.hash WHERE f.id=? AND ${s.sql}`).get(id, ...s.params) as unknown as FileRow | undefined ?? null;
  }
  list(userId: Scope, projectId: string | null): FileRow[] {
    const s = scope(userId, 'f.user_id');
    return this.db.prepare(`SELECT f.*,b.size,b.storage FROM files f JOIN file_blobs b ON b.hash=f.hash WHERE ${s.sql} AND f.project_id IS ? ORDER BY f.created_at DESC`).all(...s.params, projectId) as unknown as FileRow[];
  }
  search(name: string, userId: Scope): FileRow[] {
    const s = scope(userId, 'f.user_id');
    return this.db.prepare(`SELECT f.*,b.size,b.storage FROM files f JOIN file_blobs b ON b.hash=f.hash WHERE ${s.sql} AND instr(lower(f.name),lower(?))>0 ORDER BY f.created_at DESC`).all(...s.params, name) as unknown as FileRow[];
  }
  set(id: string, patch: FilePatch, userId: Scope): FileRow | null {
    if (!this.get(id, userId)) return null;
    const keys = (['name','status','error','page_count','read_mode','outline_json'] as const).filter(k => patch[k] !== undefined);
    if (keys.length) this.db.prepare(`UPDATE files SET ${keys.map(k => k+'=?').join(',')}, updated_at=? WHERE id=?`).run(...keys.map(k => patch[k] as SQLInputValue), Date.now(), id);
    return this.get(id, userId);
  }
  rename(id: string, name: string, userId: Scope): FileRow | null {
    const file = this.get(id, userId); if (!file) return null;
    this.db.exec('SAVEPOINT rename_file');
    try {
      this.documents.renameFileDocuments(id, name.slice(0, name.length - fileExtension(name).length), userId);
      if (file.kind === 'image' && file.chat_id) this.messages.renameImages(file.chat_id, file.hash, name, userId);
      const result = this.set(id, { name }, userId);
      this.db.exec('RELEASE rename_file');
      return result;
    } catch (err) { this.db.exec('ROLLBACK TO rename_file'); this.db.exec('RELEASE rename_file'); throw err; }
  }
  outline(file: FileRow): unknown { return file.outline_json ? parseColumn(file.outline_json, 'object') : null; }
  move(id: string, projectId: string | null, userId: Scope): boolean {
    const file = this.get(id, userId); if (!file) return false;
    if (projectId !== null && !this.projectExists(projectId, file.user_id)) return false;
    this.db.exec('SAVEPOINT move_file');
    try {
      const existing = this.db.prepare('SELECT id FROM files WHERE id != ? AND user_id IS ? AND project_id IS ? AND hash = ?')
        .get(id, file.user_id, projectId, file.hash) as { id: string } | undefined;
      if (existing) {
        const survivor = this.get(existing.id, file.user_id)!;
        // Move missing pages intact; their ids remain stable. For a blank page,
        // take the duplicate's contents while preserving the survivor's page id.
        this.db.prepare(`UPDATE file_pages SET file_id = ? WHERE file_id = ?
          AND page NOT IN (SELECT page FROM file_pages WHERE file_id = ?)`).run(survivor.id, id, survivor.id);
        this.db.prepare(`UPDATE file_pages AS dst SET
          (text, text_source, status, image_hash, model, error, updated_at) =
          (SELECT src.text, src.text_source,
             CASE WHEN (CASE src.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 WHEN 'needs_read' THEN 2 WHEN 'text' THEN 3 WHEN 'read' THEN 4 END) <
                            (CASE dst.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 WHEN 'needs_read' THEN 2 WHEN 'text' THEN 3 WHEN 'read' THEN 4 END)
                  THEN dst.status ELSE src.status END,
             COALESCE(src.image_hash, dst.image_hash), src.model, src.error, src.updated_at
           FROM file_pages src WHERE src.file_id = ? AND src.page = dst.page)
          WHERE dst.file_id = ?
            AND EXISTS (SELECT 1 FROM file_pages src WHERE src.file_id = ? AND src.page = dst.page
              AND trim(dst.text) = '' AND (trim(src.text) != '' OR
                (CASE src.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 WHEN 'needs_read' THEN 2 WHEN 'text' THEN 3 WHEN 'read' THEN 4 END) >
                (CASE dst.status WHEN 'failed' THEN 0 WHEN 'pending' THEN 1 WHEN 'needs_read' THEN 2 WHEN 'text' THEN 3 WHEN 'read' THEN 4 END)))`)
          .run(id, survivor.id, id);
        this.db.prepare(`INSERT OR IGNORE INTO file_summaries(file_id,section,text,model,created_at)
          SELECT ?,section,text,model,created_at FROM file_summaries WHERE file_id = ?`).run(survivor.id, id);
        const sourceAdvanced = STATUS_RANK[file.status] > STATUS_RANK[survivor.status];
        const status = sourceAdvanced ? file.status : survivor.status;
        const readMode = file.read_mode && (!survivor.read_mode || MODE_RANK[file.read_mode] > MODE_RANK[survivor.read_mode])
          ? file.read_mode : survivor.read_mode;
        const pageCount = file.page_count === null ? survivor.page_count
          : survivor.page_count === null ? file.page_count : Math.max(file.page_count, survivor.page_count);
        const outline = sourceAdvanced ? file.outline_json || survivor.outline_json : survivor.outline_json || file.outline_json;
        this.db.prepare(`UPDATE files SET status=?, error=?, page_count=?, read_mode=?, outline_json=?,
          original_hash=COALESCE(original_hash,?), chat_id=COALESCE(chat_id,?), updated_at=? WHERE id=?`)
          .run(status, sourceAdvanced ? file.error : survivor.error, pageCount, readMode, outline, file.original_hash, file.chat_id, Date.now(), survivor.id);
        this.documents.repointFile(id, survivor.id);
        this.db.prepare('UPDATE file_reads SET file_id = ? WHERE file_id = ?').run(survivor.id, id);
        // Either file's page text or page ids may now differ from its vectors.
        this.embeddings.deleteOwner(CORPUS.FILES, survivor.id);
        this.embeddings.deleteOwner(CORPUS.FILES, id);
        this.db.prepare('DELETE FROM files WHERE id = ?').run(id);
      } else {
        this.db.prepare('UPDATE files SET project_id=?,updated_at=? WHERE id=?').run(projectId, Date.now(), id);
      }
      this.db.exec('RELEASE move_file');
      return true;
    } catch (err) { this.db.exec('ROLLBACK TO move_file'); this.db.exec('RELEASE move_file'); throw err; }
  }
  remove(id: string, userId: Scope): boolean {
    const s = scope(userId);
    if (!this.get(id,userId)) return false;
    this.embeddings.deleteOwner(CORPUS.FILES,id);
    return Number(this.db.prepare(`DELETE FROM files WHERE id=? AND ${s.sql}`).run(id, ...s.params).changes) > 0;
  }
  removeByProject(projectId: string, userId: Scope): number {
    const rows=this.list(userId,projectId);
    for (const row of rows) this.remove(row.id,userId);
    return rows.length;
  }
  removeByChat(chatId: string, userId: Scope): string[] {
    const s = scope(userId);
    const rows = this.db.prepare(`SELECT id FROM files WHERE chat_id = ? AND ${s.sql}`).all(chatId, ...s.params) as { id: string }[];
    for (const { id } of rows) this.remove(id, userId);
    return rows.map(({ id }) => id);
  }
  moveProjectToSpace(projectId: string, userId: Scope): number {
    const rows = this.list(userId, projectId);
    this.db.exec('SAVEPOINT move_project_files');
    try {
      for (const f of rows) if (!this.move(f.id, null, userId)) throw new Error('File disappeared during project move');
      this.db.exec('RELEASE move_project_files');
      return rows.length;
    } catch (err) { this.db.exec('ROLLBACK TO move_project_files'); this.db.exec('RELEASE move_project_files'); throw err; }
  }
  setOriginal(id: string, blob: Omit<BlobRow, 'created_at'>, userId: Scope): boolean {
    if (!this.get(id, userId)) return false;
    this.db.prepare('INSERT OR IGNORE INTO file_blobs(hash,size,storage,created_at) VALUES(?,?,?,?)').run(blob.hash,blob.size,blob.storage,Date.now());
    this.db.prepare('UPDATE files SET original_hash=?,updated_at=? WHERE id=?').run(blob.hash,Date.now(),id); return true;
  }
  putBlob(blob: Omit<BlobRow, 'created_at'>): void { this.db.prepare('INSERT OR IGNORE INTO file_blobs(hash,size,storage,created_at) VALUES(?,?,?,?)').run(blob.hash,blob.size,blob.storage,Date.now()); }
  attachPageBlob(fileId: string, page: number, blob: Omit<BlobRow, 'created_at'>, userId: Scope): boolean {
    const current = this.getPage(fileId, page, userId);
    if (!current) return false;
    this.db.exec('SAVEPOINT attach_page_blob');
    try {
      this.putBlob(blob);
      this.upsertPage(fileId, { page, status: current.status, image_hash: blob.hash }, userId);
      this.db.exec('RELEASE attach_page_blob');
      return true;
    } catch (err) {
      this.db.exec('ROLLBACK TO attach_page_blob');
      this.db.exec('RELEASE attach_page_blob');
      throw err;
    }
  }
  blob(hash: string): BlobRow | null { return this.db.prepare('SELECT * FROM file_blobs WHERE hash=?').get(hash) as unknown as BlobRow | undefined ?? null; }
  versions(id: string, userId: Scope): FileVersionRow[] {
    const file = this.get(id, userId); if (!file) return [];
    const rows = this.db.prepare('SELECT v.version,v.hash,b.size,v.created_at FROM file_versions v JOIN file_blobs b ON b.hash=v.hash WHERE v.file_id=? ORDER BY v.version DESC').all(id) as unknown as Omit<FileVersionRow, 'current'>[];
    return rows.length ? rows.map((row, i) => ({ ...row, current: i === 0 })) : [{ version: 1, hash: file.hash, size: file.size, created_at: file.updated_at, current: true }];
  }
  replaceContent(id: string, blob: Omit<BlobRow, 'created_at'>, text: string, userId: Scope, expectedHash?: string): { file: FileRow; version: number; unchanged: boolean } {
    const file = this.get(id, userId); if (!file) throw new Error('File not found');
    if (expectedHash !== undefined && file.hash !== expectedHash) throw new Error('File changed while saving; try again');
    const versions = this.versions(id, userId);
    if (file.hash === blob.hash) return { file, version: versions[0].version, unchanged: true };
    const duplicate = this.list(file.user_id, file.project_id).find(f => f.id !== id && f.hash === blob.hash);
    if (duplicate) throw new Error(`identical content already exists as ${duplicate.name} (link: [${duplicate.name.replace(/[\[\]]/g, '')}](/api/files/${duplicate.id}/content?raw=1)); ${file.name} was not changed`);
    this.db.exec('SAVEPOINT replace_file_content');
    try {
      this.putBlob(blob);
      const now = Date.now(), version = versions[0].version + 1;
      this.db.prepare('INSERT OR IGNORE INTO file_versions(file_id,version,hash,created_at) VALUES(?,?,?,?)').run(id, versions[0].version, file.hash, versions[0].created_at);
      this.db.prepare('INSERT INTO file_versions(file_id,version,hash,created_at) VALUES(?,?,?,?)').run(id, version, blob.hash, now);
      this.db.prepare('UPDATE files SET hash=?, status=\'ready\', error=NULL, page_count=1, read_mode=NULL, outline_json=NULL, updated_at=? WHERE id=?').run(blob.hash, now, id);
      this.embeddings.deleteOwner(CORPUS.FILES, id);
      this.db.prepare('DELETE FROM file_pages WHERE file_id=?').run(id);
      this.db.prepare('DELETE FROM file_summaries WHERE file_id=?').run(id);
      this.upsertPage(id, { page: 1, status: 'text', text, text_source: 'layer' }, userId);
      this.db.prepare('DELETE FROM file_versions WHERE file_id=? AND version NOT IN (SELECT version FROM file_versions WHERE file_id=? ORDER BY version DESC LIMIT ?)').run(id, id, FILE_VERSION_LIMIT + 1);
      this.db.exec('RELEASE replace_file_content');
      return { file: this.get(id, userId)!, version, unchanged: false };
    } catch (err) { this.db.exec('ROLLBACK TO replace_file_content'); this.db.exec('RELEASE replace_file_content'); throw err; }
  }
  blobBytes(): number { return Number((this.db.prepare('SELECT COALESCE(SUM(size),0) AS bytes FROM file_blobs').get() as { bytes: number }).bytes); }
  usage(userId: Scope): { kind: FileKind; storage: 'local'|'r2'; bytes: number; count: number }[] {
    const s = scope(userId, 'f.user_id');
    return this.db.prepare(`WITH owned AS (SELECT f.id,f.kind,f.hash,f.original_hash FROM files f WHERE ${s.sql}),
      refs AS (SELECT hash,kind FROM owned UNION ALL SELECT original_hash,kind FROM owned WHERE original_hash IS NOT NULL
        UNION ALL SELECT p.image_hash,o.kind FROM file_pages p JOIN owned o ON o.id=p.file_id WHERE p.image_hash IS NOT NULL
        UNION ALL SELECT v.hash,o.kind FROM file_versions v JOIN owned o ON o.id=v.file_id),
      unique_refs AS (SELECT hash,MIN(kind) kind FROM refs GROUP BY hash)
      SELECT r.kind,b.storage,SUM(b.size) bytes,COUNT(*) count FROM unique_refs r JOIN file_blobs b ON b.hash=r.hash GROUP BY r.kind,b.storage`)
      .all(...s.params) as unknown as {kind:FileKind;storage:'local'|'r2';bytes:number;count:number}[];
  }
  unreferencedBlobs(): BlobRow[] { return this.db.prepare(`SELECT * FROM file_blobs b WHERE NOT EXISTS(SELECT 1 FROM files f WHERE f.hash=b.hash OR f.original_hash=b.hash) AND NOT EXISTS(SELECT 1 FROM file_pages p WHERE p.image_hash=b.hash) AND NOT EXISTS(SELECT 1 FROM file_versions v WHERE v.hash=b.hash)`).all() as unknown as BlobRow[]; }
  deleteBlob(hash: string): boolean { return Number(this.db.prepare(`DELETE FROM file_blobs WHERE hash=? AND NOT EXISTS(SELECT 1 FROM files WHERE hash=? OR original_hash=?) AND NOT EXISTS(SELECT 1 FROM file_pages WHERE image_hash=?) AND NOT EXISTS(SELECT 1 FROM file_versions WHERE hash=?)`).run(hash,hash,hash,hash,hash).changes)>0; }
  upsertPage(fileId: string, page: PageInput, userId: Scope): PageRow | null {
    if (!this.get(fileId,userId)) return null;
    const previous = this.getPage(fileId,page.page,userId);
    this.db.prepare(`INSERT INTO file_pages(file_id,page,text,text_source,status,image_hash,model,error,updated_at) VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(file_id,page) DO UPDATE SET text=excluded.text,text_source=excluded.text_source,status=excluded.status,image_hash=excluded.image_hash,model=excluded.model,error=excluded.error,updated_at=excluded.updated_at`)
      .run(fileId,page.page,page.text ?? previous?.text ?? '',page.text_source === undefined ? previous?.text_source ?? null : page.text_source,
        page.status,page.image_hash === undefined ? previous?.image_hash ?? null : page.image_hash,
        page.model === undefined ? previous?.model ?? null : page.model,page.error === undefined ? previous?.error ?? null : page.error,Date.now());
    return this.getPage(fileId,page.page,userId);
  }
  getPage(fileId: string, page: number, userId: Scope): PageRow | null { if (!this.get(fileId,userId)) return null; return this.db.prepare('SELECT * FROM file_pages WHERE file_id=? AND page=?').get(fileId,page) as unknown as PageRow | undefined ?? null; }
  pageRange(fileId: string, from: number, to: number, userId: Scope): PageRow[] { if (!this.get(fileId,userId)) return []; return this.db.prepare('SELECT * FROM file_pages WHERE file_id=? AND page BETWEEN ? AND ? ORDER BY page').all(fileId,from,to) as unknown as PageRow[]; }
  pageStatuses(fileId: string, userId: Scope): PageRow[] { return this.pageRange(fileId,0,Number.MAX_SAFE_INTEGER,userId); }
  nextPages(fileId: string, limit: number, userId: Scope): PageRow[] { if (!this.get(fileId,userId)) return []; return this.db.prepare("SELECT * FROM file_pages WHERE file_id=? AND status='needs_read' ORDER BY page LIMIT ?").all(fileId,limit) as unknown as PageRow[]; }
  searchPages(query: string, userId: Scope, filter: { fileId?: string; projectId?: string | null; any?: boolean } = {}): PageRow[] {
    const match=ftsQuery(query, { any: filter.any }); if (!match) return [];
    const s=scope(userId,'f.user_id'); const clauses=[s.sql,'file_pages_fts MATCH ?']; const args: SQLInputValue[]=[...s.params,match];
    if (filter.fileId !== undefined) { clauses.push('f.id=?'); args.push(filter.fileId); }
    if (filter.projectId !== undefined) { clauses.push('f.project_id IS ?'); args.push(filter.projectId); }
    return this.db.prepare(`SELECT p.* FROM file_pages_fts JOIN file_pages p ON p.id=file_pages_fts.rowid JOIN files f ON f.id=p.file_id WHERE ${clauses.join(' AND ')} ORDER BY rank`).all(...args) as unknown as PageRow[];
  }
  missingVectors(modelKey: string): string[] {
    return this.db.prepare(`SELECT DISTINCT p.file_id AS id FROM file_pages p LEFT JOIN embeddings e
      ON e.corpus=? AND e.unit_id=p.id AND e.model_key=? AND e.chunk=0
      WHERE trim(p.text) != '' AND e.unit_id IS NULL`).all(CORPUS.FILES, modelKey).map(r => r.id as string);
  }
  getSummary(fileId: string, section: string, userId: Scope): SummaryRow | null { if (!this.get(fileId,userId)) return null; return this.db.prepare('SELECT * FROM file_summaries WHERE file_id=? AND section=?').get(fileId,section) as unknown as SummaryRow | undefined ?? null; }
  setSummary(fileId: string, section: string, text: string, model: string | null, userId: Scope): boolean { if (!this.get(fileId,userId)) return false; this.db.prepare('INSERT OR REPLACE INTO file_summaries(file_id,section,text,model,created_at) VALUES(?,?,?,?,?)').run(fileId,section,text,model,Date.now()); return true; }
  addRead(fileId: string, model: string, usage: unknown, userId: Scope): boolean { const f=this.get(fileId,userId); if (!f) return false; this.db.prepare('INSERT INTO file_reads(user_id,file_id,model,usage_json,created_at) VALUES(?,?,?,?,?)').run(f.user_id,fileId,model,JSON.stringify(usage),Date.now()); return true; }
  recordRead(fileId: string, model: string, usage: unknown, owner: string | null): void {
    this.db.prepare('INSERT INTO file_reads(user_id,file_id,model,usage_json,created_at) VALUES(?,?,?,?,?)').run(owner,fileId,model,JSON.stringify(usage),Date.now());
  }
  reads(userId: Scope): { model: string; usage: unknown }[] { const s=scope(userId); return (this.db.prepare(`SELECT model,usage_json FROM file_reads WHERE ${s.sql}`).all(...s.params) as {model:string;usage_json:string}[]).map(r=>({model:r.model,usage:parseColumn(r.usage_json,'object')})); }
  readTotals(userId: Scope): { model: string; requests: number; inputTokens: number; outputTokens: number }[] {
    const totals = new Map<string, {model:string;requests:number;inputTokens:number;outputTokens:number}>();
    for (const row of this.reads(userId)) {
      const total = totals.get(row.model) ?? {model:row.model,requests:0,inputTokens:0,outputTokens:0};
      const usage = row.usage as Record<string, unknown> | undefined;
      const input = usage?.input_tokens ?? usage?.prompt_tokens, output = usage?.output_tokens ?? usage?.completion_tokens;
      total.requests++;
      if (typeof input === 'number' && Number.isFinite(input)) total.inputTokens += input;
      if (typeof output === 'number' && Number.isFinite(output)) total.outputTokens += output;
      totals.set(row.model,total);
    }
    return [...totals.values()];
  }
  unfinished(userId: Scope): FileRow[] { const s=scope(userId,'f.user_id'); return this.db.prepare(`SELECT f.*,b.size,b.storage FROM files f JOIN file_blobs b ON b.hash=f.hash WHERE ${s.sql} AND f.status IN ('stored','processing','awaiting_choice','partial')`).all(...s.params) as unknown as FileRow[]; }
}
