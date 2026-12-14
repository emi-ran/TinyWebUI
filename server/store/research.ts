import type { DatabaseSync } from 'node:sqlite';
import type { ResearchRun, ResearchSummary } from '../../shared/research.ts';
import { parseColumn } from './wire.ts';
import { scope, ALL_USERS, type Scope } from './scope.ts';

type Owner = string | null;
interface Row { id: string; chat_id: string; user_id: Owner; ledger_json: string }

function decode(row: Row | undefined): ResearchRun | null {
  if (!row) return null;
  const value = parseColumn(row.ledger_json, 'object');
  if (!value || value.id !== row.id || value.chatId !== row.chat_id || !Array.isArray(value.events)) return null;
  // Only this store writes a ledger. Routing and ownership come from the SQL columns.
  return value as unknown as ResearchRun;
}

export class ResearchStore {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) { this.db = db; }

  get(id: string, owner: Owner): ResearchRun | null {
    const s = scope(owner);
    return decode(this.db.prepare(`SELECT * FROM research_runs WHERE id = ? AND ${s.sql}`).get(id, ...s.params) as Row | undefined);
  }

  list(chatId: string, owner: Owner): ResearchSummary[] {
    const s = scope(owner);
    return (this.db.prepare(`SELECT id, chat_id AS chatId, updated_at AS updatedAt,
      json_extract(ledger_json,'$.question') AS question, json_extract(ledger_json,'$.mode') AS mode,
      json_extract(ledger_json,'$.status') AS status FROM research_runs
      WHERE chat_id = ? AND ${s.sql} AND json_valid(ledger_json) ORDER BY updated_at DESC`)
      .all(chatId, ...s.params) as unknown as ResearchSummary[]);
  }

  /** Charge and acquire the active slot together, before launching any work. */
  begin(run: ResearchRun, owner: Owner, charge?: 'plan' | 'start'): 'busy' | 'quota' | null {
    const s = scope(owner);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.db.prepare(`SELECT 1 FROM research_runs WHERE active=1 AND ${s.sql}`).get(...s.params)) {
        this.db.exec('ROLLBACK');
        return 'busy';
      }
      if (charge) {
        const day = new Date().toISOString().slice(0, 10);
        const result = this.db.prepare(`INSERT INTO research_daily(owner,day,kind,used) VALUES (?,?,?,1)
          ON CONFLICT(owner,day,kind) DO UPDATE SET used=used+1 WHERE used < ?`)
          .run(owner ?? '', day, charge, run.limits.daily);
        if (!result.changes) {
          this.db.exec('ROLLBACK');
          return 'quota';
        }
      }
      if (charge === 'plan') {
        this.db.prepare('INSERT INTO research_runs VALUES (?,?,?,1,?,?)')
          .run(run.id, run.chatId, owner, run.updatedAt, JSON.stringify(run));
      } else if (!this.save(run, owner, true)) throw new Error('Research no longer exists');
      this.db.exec('COMMIT');
      return null;
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }

  save(run: ResearchRun, owner: Owner, active: boolean): boolean {
    const s = scope(owner);
    return Boolean(this.db.prepare(`UPDATE research_runs SET active=?, updated_at=?, ledger_json=?
      WHERE id=? AND chat_id=? AND ${s.sql}`).run(+active, run.updatedAt, JSON.stringify(run), run.id, run.chatId, ...s.params).changes);
  }

  /** Only the server's startup path calls this, never a second Store opened for a backup. */
  interruptAll(owner: typeof ALL_USERS): void {
    const s = scope(owner);
    for (const row of this.db.prepare(`SELECT * FROM research_runs WHERE active=1 AND ${s.sql}`).all(...s.params) as unknown as Row[]) {
      const run = decode(row);
      if (!run) {
        this.db.prepare('UPDATE research_runs SET active=0 WHERE id=?').run(row.id);
        continue;
      }
      run.status = 'interrupted';
      run.updatedAt = Date.now();
      run.events.push({ seq: run.events.length + 1, at: run.updatedAt, step: 'status', status: run.status, counters: { ...run.counters } });
      this.save(run, row.user_id, false);
    }
  }

  claimUnowned(userId: string): void {
    this.db.prepare('UPDATE research_runs SET user_id=? WHERE user_id IS NULL').run(userId);
  }
}
