/* Feedback people send to the admins, with its screenshots. One inbox, one read state for all admins. */
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { FeedbackItem, FeedbackKind } from '../../shared/feedback.ts';

export interface FeedbackImage { mime: string; data: Uint8Array }

interface Row {
  id: string; kind: FeedbackKind; text: string; createdAt: number; readAt: number | null;
  from: string | null; email: string | null;
}

export class FeedbackStore {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  add(owner: string | null, kind: FeedbackKind, text: string, images: FeedbackImage[], now = Date.now()): string {
    const id = randomUUID();
    this.db.exec('SAVEPOINT add_feedback');
    try {
      this.db.prepare('INSERT INTO feedback (id, user_id, kind, body, created_at) VALUES (?, ?, ?, ?, ?)').run(id, owner, kind, text, now);
      const insert = this.db.prepare('INSERT INTO feedback_images (id, feedback_id, position, mime, data) VALUES (?, ?, ?, ?, ?)');
      images.forEach((image, position) => insert.run(randomUUID(), id, position, image.mime, image.data));
      this.db.exec('RELEASE add_feedback');
    } catch (err) { this.db.exec('ROLLBACK TO add_feedback'); this.db.exec('RELEASE add_feedback'); throw err; }
    return id;
  }

  countSince(owner: string | null, since: number): number {
    return this.db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE user_id IS ? AND created_at >= ?').get(owner, since)!.n as number;
  }

  list(limit = 200): FeedbackItem[] {
    const rows = this.db.prepare(`SELECT f.id, f.kind, f.body AS text, f.created_at AS createdAt, f.read_at AS readAt,
      u.name AS "from", u.email AS email FROM feedback f LEFT JOIN users u ON u.id = f.user_id
      ORDER BY f.created_at DESC, f.rowid DESC LIMIT ?`).all(limit) as unknown as Row[];
    const images = this.db.prepare('SELECT id FROM feedback_images WHERE feedback_id = ? ORDER BY position');
    return rows.map(({ readAt, ...row }) => ({ ...row, unread: readAt == null, images: images.all(row.id).map((i) => i.id as string) }));
  }

  unread(): number {
    return this.db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE read_at IS NULL').get()!.n as number;
  }

  markRead(id: string, now = Date.now()): boolean {
    return this.db.prepare('UPDATE feedback SET read_at = COALESCE(read_at, ?) WHERE id = ?').run(now, id).changes > 0;
  }

  remove(id: string): boolean {
    return this.db.prepare('DELETE FROM feedback WHERE id = ?').run(id).changes > 0;
  }

  image(id: string): FeedbackImage | null {
    const row = this.db.prepare('SELECT mime, data FROM feedback_images WHERE id = ?').get(id);
    return row ? { mime: row.mime as string, data: row.data as Uint8Array } : null;
  }
}
