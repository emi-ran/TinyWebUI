import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ALL_USERS, ownerOf, scope, type Scope } from './scope.ts';

export type MemoryKind = 'profile' | 'episodic';
export interface Memory { id: string; content: string; kind: MemoryKind; createdAt: number; updatedAt: number }
interface Row { id: string; content: string; kind: MemoryKind; created_at: number; updated_at: number }
type ProjectedRow = Row & { projectId: string | null; projectName: string | null };
export type MemoryWithProject = Memory & { projectId: string | null; projectName: string | null };
const PROJECTED = `SELECT m.id, m.content, m.kind, m.created_at, m.updated_at,
  m.project_id AS projectId, f.name AS projectName FROM memories m
  LEFT JOIN folders f ON f.id = m.project_id AND f.user_id IS m.user_id`;
const projected = (row: ProjectedRow): MemoryWithProject => ({ ...view(row), projectId: row.projectId, projectName: row.projectName });
const view = (row: Row): Memory => ({ id: row.id, content: row.content, kind: row.kind, createdAt: row.created_at, updatedAt: row.updated_at });
// Serialized profile array in UTF-16 code units, including JSON punctuation.
export const PROFILE_BUDGET = 16000;
export class ProfileBudgetError extends Error {
  constructor(limit: number) { super(`Profile memory limit (${limit} serialized characters) exceeded; shorten or remove profile memories first.`); }
}
const profileSize = (memories: Memory[]) => JSON.stringify(memories.filter((m) => m.kind === 'profile')).length;
// The unauthenticated installation owns only unowned memories, never every account's memories.
const ownScope = (userId: Scope) => scope(userId === ALL_USERS ? null : userId);
const normalized = (text: string) => text.toLocaleLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
function similar(a: string, b: string): boolean {
  return normalized(a) === normalized(b);
}

export class MemoryStore {
  db: DatabaseSync;
  profileLimit: () => number;
  constructor(db: DatabaseSync, profileLimit: () => number = () => PROFILE_BUDGET) { this.db = db; this.profileLimit = profileLimit; }
  claimUnowned(userId: string): void {
    this.db.prepare('UPDATE memories SET user_id = ? WHERE user_id IS NULL').run(userId);
    this.db.prepare('UPDATE memory_imports SET user_id = ? WHERE user_id IS NULL').run(userId);
  }
  deleteProject(projectId: string, userId: Scope): number {
    const s = ownScope(userId);
    return Number(this.db.prepare(`DELETE FROM memories WHERE project_id = ? AND ${s.sql}`).run(projectId, ...s.params).changes);
  }
  releaseProject(projectId: string, userId: Scope): void {
    const s = ownScope(userId);
    this.db.prepare(`UPDATE memories SET project_id = NULL WHERE project_id = ? AND ${s.sql}`).run(projectId, ...s.params);
  }
  list(userId: Scope): Memory[] {
    const s = ownScope(userId);
    return (this.db.prepare(`SELECT id, content, kind, created_at, updated_at FROM memories WHERE ${s.sql} ORDER BY updated_at DESC, id DESC`).all(...s.params) as unknown as Row[]).map(view);
  }
  listWithProjects(userId: Scope): MemoryWithProject[] {
    const s = scope(userId === ALL_USERS ? null : userId, 'm.user_id');
    const rows = this.db.prepare(`${PROJECTED} WHERE ${s.sql} ORDER BY m.updated_at DESC, m.id DESC`).all(...s.params) as unknown as ProjectedRow[];
    return rows.map(projected);
  }
  getWithProject(id: string, userId: Scope): MemoryWithProject | null {
    const s = scope(userId === ALL_USERS ? null : userId, 'm.user_id');
    const row = this.db.prepare(`${PROJECTED} WHERE m.id = ? AND ${s.sql}`).get(id, ...s.params) as unknown as ProjectedRow | undefined;
    return row ? projected(row) : null;
  }
  visible(userId: Scope, isolatedProjectId: string | null): Memory[] {
    const s = ownScope(userId);
    const predicate = isolatedProjectId ? 'project_id = ?' : "(project_id IS NULL OR EXISTS (SELECT 1 FROM folders f WHERE f.id = memories.project_id AND f.user_id IS memories.user_id AND f.memory_mode = 'shared'))";
    return (this.db.prepare(`SELECT id, content, kind, created_at, updated_at FROM memories WHERE ${s.sql} AND ${predicate} ORDER BY updated_at DESC, id DESC`)
      .all(...s.params, ...(isolatedProjectId ? [isolatedProjectId] : [])) as unknown as Row[]).map(view);
  }
  get(id: string, userId: Scope): Memory | null {
    const s = ownScope(userId);
    const row = this.db.prepare(`SELECT id, content, kind, created_at, updated_at FROM memories WHERE id = ? AND ${s.sql}`).get(id, ...s.params) as unknown as Row | undefined;
    return row ? view(row) : null;
  }
  private checkProfileBudget(before: Memory[], after: Memory[]): void {
    const previous = profileSize(before), next = profileSize(after);
    // Existing installations may already be over quota; permit changes that reduce it.
    const limit = this.profileLimit();
    if (next > limit && next > previous) throw new ProfileBudgetError(limit);
  }
  save(content: string, kind: MemoryKind, userId: Scope, metadata?: { id?: string; createdAt?: number; updatedAt?: number; projectId?: string | null }): { memory: Memory; duplicate: boolean } {
    const memories = this.visible(userId, metadata?.projectId ?? null);
    const existing = memories.find((m) => m.kind === kind && similar(m.content, content));
    if (existing) return { memory: existing, duplicate: true };
    const id = metadata?.id && !this.db.prepare('SELECT 1 FROM memories WHERE id = ?').get(metadata.id) ? metadata.id : randomUUID();
    const createdAt = metadata?.createdAt ?? Date.now(), updatedAt = metadata?.updatedAt ?? createdAt;
    this.checkProfileBudget(memories, [...memories, { id, content, kind, createdAt, updatedAt }]);
    this.db.prepare('INSERT INTO memories (id, user_id, content, kind, created_at, updated_at, project_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, ownerOf(userId), content, kind, createdAt, updatedAt, metadata?.projectId ?? null);
    return { memory: { id, content, kind, createdAt, updatedAt }, duplicate: false };
  }
  restore(memory: Memory, userId: Scope, projectId: string | null = null): boolean {
    const s = ownScope(userId);
    if (this.get(memory.id, userId) || this.db.prepare(`SELECT 1 FROM memory_imports WHERE source_id = ? AND ${s.sql}`).get(memory.id, ...s.params)) return false;
    const id = this.db.prepare('SELECT 1 FROM memories WHERE id = ?').get(memory.id) ? randomUUID() : memory.id;
    const memories = this.visible(userId, projectId);
    this.checkProfileBudget(memories, [...memories, { id, content: memory.content, kind: memory.kind, createdAt: memory.createdAt, updatedAt: memory.updatedAt }]);
    this.db.exec('SAVEPOINT restore_memory');
    try {
      this.db.prepare('INSERT INTO memories (id, user_id, content, kind, created_at, updated_at, project_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, ownerOf(userId), memory.content, memory.kind, memory.createdAt, memory.updatedAt, projectId);
      this.db.prepare('INSERT INTO memory_imports (user_id, source_id, memory_id) VALUES (?, ?, ?)').run(ownerOf(userId), memory.id, id);
      this.db.exec('RELEASE restore_memory');
      return true;
    } catch (err) { this.db.exec('ROLLBACK TO restore_memory'); this.db.exec('RELEASE restore_memory'); throw err; }
  }
  vector(memory: Memory, key: string, userId: Scope): number[] | null {
    const s = ownScope(userId);
    const row = this.db.prepare(`SELECT v.vector_json FROM memory_vectors v JOIN memories m ON m.id = v.memory_id WHERE m.id = ? AND m.content = ? AND v.content = m.content AND v.model_key = ? AND ${s.sql.replace('user_id', 'm.user_id')}`).get(memory.id, memory.content, key, ...s.params) as { vector_json: string } | undefined;
    if (!row) return null;
    try {
      const value: unknown = JSON.parse(row.vector_json);
      return Array.isArray(value) && value.length > 0 && value.every((n) => typeof n === 'number' && Number.isFinite(n)) ? value : null;
    } catch { return null; }
  }
  setVector(memory: Memory, key: string, vector: ArrayLike<number>, userId: Scope): boolean {
    const values = Array.from(vector);
    if (!values.length || values.some((n) => !Number.isFinite(n))) return false;
    const s = ownScope(userId);
    const result = this.db.prepare(`INSERT INTO memory_vectors (memory_id, model_key, content, vector_json) SELECT id, ?, content, ? FROM memories WHERE id = ? AND content = ? AND ${s.sql} ON CONFLICT(memory_id, model_key) DO UPDATE SET content = excluded.content, vector_json = excluded.vector_json`).run(key, JSON.stringify(values), memory.id, memory.content, ...s.params);
    return Number(result.changes) > 0;
  }
  update(id: string, patch: { content?: string; kind?: MemoryKind }, userId: Scope, projectId?: string | null): Memory | null {
    const old = this.get(id, userId);
    if (!old) return null;
    const memories = projectId === undefined ? this.list(userId) : this.visible(userId, projectId);
    const updated = { ...old, content: patch.content ?? old.content, kind: patch.kind ?? old.kind, updatedAt: Date.now() };
    this.checkProfileBudget(memories, memories.map((m) => m.id === id ? updated : m));
    const s = ownScope(userId);
    this.db.prepare(`UPDATE memories SET content = ?, kind = ?, updated_at = ? WHERE id = ? AND ${s.sql}`).run(updated.content, updated.kind, updated.updatedAt, id, ...s.params);
    if (patch.content !== undefined && patch.content !== old.content) this.db.prepare('DELETE FROM memory_vectors WHERE memory_id = ?').run(id);
    return this.get(id, userId);
  }
  delete(id: string, userId: Scope): boolean {
    const s = ownScope(userId);
    return Number(this.db.prepare(`DELETE FROM memories WHERE id = ? AND ${s.sql}`).run(id, ...s.params).changes) > 0;
  }
  deleteAll(userId: Scope): number {
    const s = ownScope(userId);
    return Number(this.db.prepare(`DELETE FROM memories WHERE ${s.sql}`).run(...s.params).changes);
  }
}
