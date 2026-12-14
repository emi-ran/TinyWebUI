import { DatabaseSync } from 'node:sqlite';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCHEMA_VERSION, migrate as migrateSchema } from './schema.ts';
import { ChatStore } from './chats.ts';
import { MessageStore } from './messages.ts';
import { AutomationStore } from './automations.ts';
import { UsageStore } from './usage.ts';
import { ResearchStore } from './research.ts';
import { FeedbackStore } from './feedback.ts';
import { DocumentStore } from './documents.ts';
import { EmbeddingStore } from './embeddings.ts';
import { TurnStore } from './turns.ts';
import { SearchStore } from './search.ts';
import { PushStore } from './push.ts';
import { AndroidPushStore } from './android_push.ts';
import { UserStore } from './users.ts';
import { ThemeStore } from './themes.ts';
import { MemoryStore } from './memory.ts';
import { FileStore } from './files.ts';
import { ProjectStore } from './projects.ts';
import { snapshotDatabase } from './full_backup.ts';
import { ALL_USERS, type Scope } from './scope.ts';

export { SCHEMA_VERSION } from './schema.ts';
export { ALL_USERS } from './scope.ts';
export { PASSAGE_SIZE, PASSAGE_OVERLAP } from './documents.ts';
export { toWire, toView, parseColumn } from './wire.ts';
export { CORPUS } from './embeddings.ts';
export { AUX_KIND } from './usage.ts';

/**
 * Conversation storage.
 *
 * The client used to hold the whole transcript and POST it back every turn,
 * which meant every tool result -- including page-sized ones -- crossed the wire
 * again on each message and eventually blew the localStorage quota. State lives
 * here now, and the client sends only the new user message.
 *
 * Two things this file deliberately does NOT do: it never parses tool output,
 * and it never special-cases a tool name. A tool result is an opaque blob from
 * an arbitrary MCP server. Everything downstream (compaction, expansion) holds
 * to the same rule.
 *
 * One connection, one object per area. Every call names its area --
 * `store.chats.list()`, `store.documents.add()` -- and each area lives in the
 * file of the same name next to this one. An area that needs another is
 * handed it here, so every dependency between areas is listed in one place.
 */

/**
 * Conversations, password hashes and session hashes: readable by the owner
 * only, like the config. A new file is created that way before SQLite opens
 * it, since SQLite gives its -wal and -shm files the database's own mode; an
 * existing one is tightened. A file someone else owns keeps the mode they set.
 */
function ownerOnly(path: string) {
  if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
  if (process.platform === 'win32') return;
  for (const p of [path, `${path}-wal`, `${path}-shm`]) {
    try { if (existsSync(p)) chmodSync(p, 0o600); } catch { /* not ours to change */ }
  }
}

/** Thrown when a database is behind and migrating was not allowed. */
export class MigrationRequiredError extends Error {}

export class Store {
  db: DatabaseSync;
  migratedFrom: number | null;
  embeddings: EmbeddingStore;
  messages: MessageStore;
  automations: AutomationStore;
  documents: DocumentStore;
  chats: ChatStore;
  turns: TurnStore;
  usage: UsageStore;
  research: ResearchStore;
  feedback: FeedbackStore;
  search: SearchStore;
  users: UserStore;
  push: PushStore;
  androidPush: AndroidPushStore;
  themes: ThemeStore;
  memories: MemoryStore;
  files: FileStore;
  projects: ProjectStore;

  /**
   * `migrate: false` refuses to touch an existing database that is behind
   * SCHEMA_VERSION instead of upgrading it on open; a brand-new file is
   * always created at the current version.
   */
  constructor(path: string, { migrate = true, profileMemoryLimit }: { migrate?: boolean; profileMemoryLimit?: () => number } = {}) {
    if (path !== ':memory:') {
      mkdirSync(dirname(path), { recursive: true });
      ownerOnly(path);
    }
    this.db = new DatabaseSync(path);
    const found = this.db.prepare('PRAGMA user_version').get()!.user_version as number;
    const fresh = !this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chats'").get();
    if (!fresh && found > SCHEMA_VERSION) {
      this.db.close();
      throw new MigrationRequiredError(`database is at schema ${found}, newer than this TinyWebUI (${SCHEMA_VERSION}); upgrade TinyWebUI`);
    }
    if (!fresh && found < SCHEMA_VERSION && !migrate) {
      this.db.close();
      throw new MigrationRequiredError(`database is at schema ${found}, needs ${SCHEMA_VERSION}: run \`tinywebui migrate\``);
    }
    this.migratedFrom = fresh ? null : found;
    migrateSchema(this.db, { fresh });

    const { db } = this;
    this.embeddings = new EmbeddingStore(db);
    this.messages = new MessageStore(db);
    this.automations = new AutomationStore(db);
    this.documents = new DocumentStore(db, { embeddings: this.embeddings });
    this.chats = new ChatStore(db, { messages: this.messages, automations: this.automations, documents: this.documents, embeddings: this.embeddings });
    this.turns = new TurnStore(db, { chats: this.chats });
    this.usage = new UsageStore(db);
    this.research = new ResearchStore(db);
    this.feedback = new FeedbackStore(db);
    this.search = new SearchStore(db);
    this.users = new UserStore(db);
    this.push = new PushStore(db);
    this.androidPush = new AndroidPushStore(db);
    this.themes = new ThemeStore(db);
    this.memories = new MemoryStore(db, profileMemoryLimit);
    this.files = new FileStore(db, (id, userId) => this.projects.get(id, userId) !== null, this.embeddings, this.documents, this.messages);
    this.projects = new ProjectStore(db, { chats: this.chats, files: this.files, memories: this.memories });
  }

  schemaVersion(): number {
    return this.db.prepare('PRAGMA user_version').get()!.user_version as number;
  }

  /**
   * Deletes the temporary chats, and their files, last touched before `before`: a tab that closed
   * without saying so leaves one behind. Called at startup, when no run is in flight.
   */
  purgeTemporary(before: number): number {
    const ids = this.chats.temporaryBefore(before);
    for (const id of ids) this.deleteChatWithFiles(id, ALL_USERS);
    return ids.length;
  }

  deleteChatWithFiles(id: string, userId: Scope): string[] | null {
    this.db.exec('SAVEPOINT delete_chat_files');
    try {
      const fileIds = this.chats.delete(id, userId) ? this.files.removeByChat(id, userId) : null;
      this.db.exec('RELEASE delete_chat_files');
      return fileIds;
    } catch (err) { this.db.exec('ROLLBACK TO delete_chat_files'); this.db.exec('RELEASE delete_chat_files'); throw err; }
  }

  /** Snapshot the live connection without copying a potentially incomplete WAL. */
  snapshot(destination: string): void {
    snapshotDatabase(this.db, destination);
  }

  /** Gives pre-account, unowned data to the first local administrator. */
  claimUnowned(userId: string, { removeUserId = null }: { removeUserId?: string | null } = {}): void {
    this.db.exec('BEGIN');
    try {
      this.chats.claimUnowned(userId);
      this.research.claimUnowned(userId);
      this.documents.claimUnowned(userId);
      this.messages.claimUnownedArtifacts(userId);
      this.automations.claimUnowned(userId);
      this.memories.claimUnowned(userId);
      this.files.claimUnowned(userId);
      if (removeUserId) this.users.removePasswordless(removeUserId);
      this.db.exec('COMMIT');
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }

  /** Cheap liveness probe of the database, for /readyz. */
  ping(): boolean {
    return this.db.prepare('SELECT 1 AS ok').get()!.ok === 1;
  }

  close(): void {
    try { this.db.close(); } catch { /* already gone */ }
  }
}
