import type { DatabaseSync } from 'node:sqlite';
import { ownerOf, type Scope } from './scope.ts';

export class AndroidPushStore {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  list(owner: Scope): { token: string }[] {
    return this.db.prepare(`SELECT token FROM android_push_tokens
      WHERE user_id IS ? AND (session_hash IS NULL OR EXISTS
        (SELECT 1 FROM sessions WHERE token_hash = session_hash AND expires_at >= ?))`)
      .all(ownerOf(owner), Date.now()) as unknown as { token: string }[];
  }

  upsert(owner: Scope, token: string, sessionHash: string | null): boolean {
    const id = ownerOf(owner);
    const existing = this.db.prepare('SELECT user_id FROM android_push_tokens WHERE token = ?').get(token) as { user_id: string | null } | undefined;
    if ((!existing || existing.user_id !== id) && this.list(owner).length >= 20) return false;
    this.db.prepare(`INSERT INTO android_push_tokens(token,user_id,session_hash) VALUES(?,?,?)
      ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id,session_hash=excluded.session_hash`)
      .run(token, id, sessionHash);
    return true;
  }

  remove(owner: Scope, token: string): void {
    this.db.prepare('DELETE FROM android_push_tokens WHERE token = ? AND user_id IS ?').run(token, ownerOf(owner));
  }
}
