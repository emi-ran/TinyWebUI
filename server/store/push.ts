import type { DatabaseSync } from 'node:sqlite';
import { ownerOf, type Scope } from './scope.ts';

export interface PushRow { endpoint: string; user_id: string | null; p256dh: string; auth: string }
export class PushStore {
  constructor(db: DatabaseSync) { this.db = db; }
  db: DatabaseSync;
  list(owner: Scope): PushRow[] {
    return this.db.prepare('SELECT * FROM push_subscriptions WHERE user_id IS ?').all(ownerOf(owner)) as unknown as PushRow[];
  }
  upsert(owner: Scope, endpoint: string, p256dh: string, auth: string): boolean {
    const id = ownerOf(owner);
    const existing = this.db.prepare('SELECT user_id FROM push_subscriptions WHERE endpoint = ?').get(endpoint) as { user_id: string | null } | undefined;
    if ((!existing || existing.user_id !== id) && this.list(owner).length >= 20) return false;
    this.db.prepare(`INSERT INTO push_subscriptions(endpoint,user_id,p256dh,auth) VALUES(?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth`).run(endpoint,id,p256dh,auth);
    return true;
  }
  remove(owner: Scope, endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id IS ?').run(endpoint, ownerOf(owner));
  }
}
