import type { DatabaseSync } from 'node:sqlite';
import { ownerOf, scope, type Scope } from './scope.ts';
import type { ChatRow, ChatStore } from './chats.ts';
import type { FileStore } from './files.ts';
import type { MemoryStore } from './memory.ts';
import type { FileAccess, MemoryMode } from '../../shared/files.ts';

export interface ProjectRow { id: string; name: string; user_id: string | null; prompt: string; memory_mode: MemoryMode; file_access: FileAccess; created_at: number; chatCount: number; fileCount: number }
export class ProjectStore {
  db: DatabaseSync;
  chats: ChatStore;
  files: FileStore;
  memories: MemoryStore;
  constructor(db: DatabaseSync, deps: { chats: ChatStore; files: FileStore; memories: MemoryStore }) {
    this.db=db; this.chats=deps.chats; this.files=deps.files; this.memories=deps.memories;
  }
  private rows(userId: Scope, condition = '1=1', value?: string): ProjectRow[] {
    const s = scope(userId, 'f.user_id');
    return this.db.prepare(`SELECT f.*,
      (SELECT COUNT(*) FROM chats c WHERE c.folder = f.name AND c.user_id IS f.user_id) AS chatCount,
      (SELECT COUNT(*) FROM files x WHERE x.project_id = f.id AND x.user_id IS f.user_id) AS fileCount
      FROM folders f WHERE ${s.sql} AND ${condition} ORDER BY f.name`).all(...s.params, ...(value === undefined ? [] : [value])) as unknown as ProjectRow[];
  }
  list(userId: Scope): ProjectRow[] { return this.rows(userId); }
  get(id: string, userId: Scope): ProjectRow | null { return this.rows(userId, 'f.id = ?', id)[0] ?? null; }
  getByName(name: string, userId: Scope): ProjectRow | null { return this.rows(userId, 'f.name = ?', name)[0] ?? null; }
  projectFor(chat: Pick<ChatRow,'folder'|'user_id'>): ProjectRow | null { return chat.folder ? this.getByName(chat.folder,chat.user_id) : null; }
  canReadChat(asking: ChatRow, target: ChatRow): boolean {
    if (asking.user_id !== target.user_id) return false;
    const from = this.projectFor(asking), to = this.projectFor(target);
    return from?.memory_mode === 'isolated' ? from.id === to?.id : to?.memory_mode !== 'isolated';
  }
  create(name: string, userId: Scope): ProjectRow | null { const clean=this.chats.createFolder(name,userId); return clean ? this.getByName(clean,ownerOf(userId)) : null; }
  update(id: string, patch: { name?: string; prompt?: string; memoryMode?: MemoryMode; fileAccess?: FileAccess }, userId: Scope): ProjectRow | null | 'taken' {
    const p=this.get(id,userId); if (!p) return null;
    this.db.exec('SAVEPOINT update_project');
    try {
      const result=this.chats.updateFolder(p.name,{rename:patch.name,prompt:patch.prompt},p.user_id);
      if (result==='taken' || result==='missing') { this.db.exec('RELEASE update_project'); return result === 'taken' ? 'taken' : null; }
      if (patch.memoryMode !== undefined) this.chats.setFolderMemoryMode(id,patch.memoryMode,p.user_id);
      if (patch.fileAccess !== undefined) this.db.prepare('UPDATE folders SET file_access = ? WHERE id = ? AND user_id IS ?').run(patch.fileAccess, id, p.user_id);
      const updated = this.get(id,p.user_id);
      this.db.exec('RELEASE update_project');
      return updated;
    } catch (err) { this.db.exec('ROLLBACK TO update_project'); this.db.exec('RELEASE update_project'); throw err; }
  }
  delete(id: string, files: 'delete'|'move', userId: Scope, options: { withChats?: boolean } = {}): boolean {
    const p=this.get(id,userId); if (!p) return false;
    this.db.exec('SAVEPOINT delete_project');
    try {
      if (files==='delete') this.files.removeByProject(id,p.user_id); else this.files.moveProjectToSpace(id,p.user_id);
      if (p.memory_mode==='isolated') this.memories.deleteProject(id,p.user_id);
      else this.memories.releaseProject(id,p.user_id);
      this.chats.deleteFolder(p.name,p.user_id, options);
      this.db.exec('RELEASE delete_project'); return true;
    } catch(err) { this.db.exec('ROLLBACK TO delete_project'); this.db.exec('RELEASE delete_project'); throw err; }
  }
  isolated(userId: Scope): { id: string; name: string }[] { return this.list(userId).filter(p=>p.memory_mode==='isolated').map(({id,name})=>({id,name})); }
}
