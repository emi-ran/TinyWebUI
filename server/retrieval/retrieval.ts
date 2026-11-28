import { createHash } from 'node:crypto';
import { ALL_USERS, CORPUS, type Store } from '../store/index.ts';
import type { CorpusName } from '../store/embeddings.ts';
import type { Scope } from '../store/scope.ts';
import type { Turn } from '../store/turns.ts';
import type { RetrievalConfig } from '../config/config.ts';
import type { Embedder } from './embedding.ts';
import { logger } from '../log.ts';

const log = logger('retrieval');
const INGEST_FAILURE_COOLDOWN_MS = 30_000;
// A query embedding slower than this falls back to word matching. A hosted provider
// often needs more than a second.
const QUERY_EMBED_TIMEOUT_MS = 3000;

/**
 * Search for everything the model can look things up in: lexical (FTS5 BM25,
 * the default), dense (local embeddings), or hybrid (both, fused). One engine,
 * any number of CORPORA -- documents and past chat turns ship built in.
 *
 * A corpus is a set of searchable UNITS (a document passage, a chat turn),
 * each belonging to an OWNER (the document, the chat). It tells the engine:
 *
 *   units(owner)                  [{ id, text }] -- what to embed for an owner
 *   ownersMissing(modelKey)       owners with units not yet embedded (backfill)
 *   candidates(scope)             unit ids one search ranks
 *   lexical(scope, query, {any})  Map(unit id -> BM25, higher is better)
 *   hydrate(hits, scope)          the result rows, from [{ id, rank, dense, bm25 }]
 *   ownersOf?(scope)              owners to embed before searching (else rely on ingest/backfill)
 *   mutable?                      true when a unit's text can change under the same id
 *   maintain?(engine, log)        one-time upkeep at backfill (e.g. re-splitting)
 *
 * Small-to-big: a unit is cut into CHUNKS sized to the embedding model, every
 * chunk is embedded, a unit scores by its best chunk, and the caller gets the
 * whole unit. BM25 scores units directly.
 *
 * The fusion is TinySearch's weighted Reciprocal Rank Fusion
 * (hybrid_embed_search_service.py): each side ranks every candidate, which
 * scores
 *
 *     (1 - denseWeight) / (k + bm25Rank) + denseWeight / (k + denseRank)
 *
 * with k = 60 and denseWeight = 0.5 by default, and ties break on the dense
 * score, then the BM25 score, then candidate order -- fully deterministic.
 *
 * Vectors are computed once per unit, stored in SQLite (`embeddings`), and
 * reused by every query; only the query itself is embedded at search time.
 */

export interface Unit { id: number; text: string }
/** A ranked unit, with the scores that ranked it (null: that side did not score). */
export interface ScoredHit { id: number; rank: number; dense: number | null; bm25: number | null }
type Scores = Pick<ScoredHit, 'rank' | 'dense' | 'bm25'>;

/** The adapter described above. `S` is what a search is scoped by, `R` a hydrated result. */
export interface Corpus<S = any, R = unknown> {
  units(owner: string): Unit[];
  ownersMissing(modelKey: string): string[];
  candidates(scope: S): number[];
  lexical(scope: S, query: string, opts: { any: boolean }): Map<number, number>;
  hydrate(hits: ScoredHit[], scope: S): R[];
  ownersOf?(scope: S): string[];
  mutable?: boolean;
  maintain?(engine: Retrieval, log: (line: string) => void): void;
}

export interface DocumentScope { docId: string }
export interface PassageHit extends Scores { passageIdx: number; charStart: number; body: string }
/** `folder`: only chats in that folder (a chat in a folder searches only its own); absent or null, all of them. */
export interface ChatScope { userId: Scope; excludeChatId: string | null; folder?: string | null }
export interface TurnHit extends Turn, Scores { chatTitle: string }
export interface FileScope { userId: Scope; fileIds: string[] }
export interface FilePageHit extends Scores { fileId: string; page: number; text: string }

export function filesCorpus(store: Store): Corpus<FileScope, FilePageHit> {
  const pages = ({ userId, fileIds }: FileScope) => fileIds.flatMap(id => store.files.pageStatuses(id, userId)).filter(p => p.text.trim());
  return {
    mutable: true,
    units: fileId => store.files.pageStatuses(fileId, ALL_USERS).filter(p => p.text.trim()).map(p => ({ id: p.id, text: p.text })),
    ownersMissing: key => store.files.missingVectors(key),
    ownersOf: scope => scope.fileIds.filter(id => !!store.files.get(id, scope.userId)),
    candidates: scope => pages(scope).map(p => p.id),
    lexical(scope, query, { any }) {
      const allowed = new Set(scope.fileIds);
      return new Map(store.files.searchPages(query, scope.userId, { any }).filter(p => allowed.has(p.file_id)).map((p, i) => [p.id, 1 / (i + 1)]));
    },
    hydrate(hits, scope) {
      const byId = new Map(pages(scope).map(p => [p.id, p]));
      return hits.flatMap(hit => {
        const page = byId.get(hit.id);
        return page ? [{ ...hit, fileId: page.file_id, page: page.page, text: page.text }] : [];
      });
    }
  };
}

const cosine = (a: Float32Array, b: Float32Array) => {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
};

const digestOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 32);

/**
 * 1-based competition ranks by descending score: equal scores share a rank
 * (1, 2, 2, 4). One deliberate departure from TinySearch's _rank_by_score,
 * which numbers ties in input order -- there, a query with no BM25 match
 * at all still hands the first candidate a lexical lead. Shared ranks make a
 * side that cannot tell candidates apart stay neutral.
 */
function ranksOf(scores: number[]) {
  const order = scores.map((s, i) => i).sort((a, b) => scores[b] - scores[a]);
  const ranks: number[] = new Array(scores.length);
  order.forEach((idx, r) => {
    const prev = order[r - 1];
    ranks[idx] = r > 0 && scores[prev] === scores[idx] ? ranks[prev] : r + 1;
  });
  return ranks;
}

/**
 * Weighted RRF over parallel score lists. Returns candidate indices, best
 * first, with the scores that decided them.
 */
export function fuse(bm25Scores: number[], denseScores: number[], { denseWeight = 0.5, k = 60 } = {}) {
  const sparseWeight = 1 - denseWeight;
  const bm25Ranks = ranksOf(bm25Scores);
  const denseRanks = ranksOf(denseScores);
  const rows = bm25Scores.map((_, i) => ({
    index: i,
    bm25: bm25Scores[i],
    dense: denseScores[i],
    rrf: (sparseWeight > 0 ? sparseWeight / (k + bm25Ranks[i]) : 0) + (denseWeight > 0 ? denseWeight / (k + denseRanks[i]) : 0)
  }));
  rows.sort((a, b) => b.rrf - a.rrf || b.dense - a.dense || b.bm25 - a.bm25 || a.index - b.index);
  return rows;
}

/** Attached documents: one unit per passage. Scope: { docId }. */
export function documentsCorpus(store: Store): Corpus<DocumentScope, PassageHit> {
  return {
    units: (docId) => store.documents.passages(docId).map((p) => ({ id: p.rowid, text: p.body })),
    ownersMissing: (key) => store.documents.missingVectors(key),
    ownersOf: ({ docId }) => [docId],
    candidates: ({ docId }) => store.documents.passages(docId).map((p) => p.rowid),
    lexical: ({ docId }, query, { any }) => store.documents.lexicalScores(docId, query, { any }),
    hydrate(hits, { docId }) {
      const byId = new Map(store.documents.passages(docId).map((p) => [p.rowid, p]));
      return hits.map((h) => {
        const p = byId.get(h.id)!;
        return { passageIdx: p.passageIdx, charStart: p.charStart, body: p.body, rank: h.rank, dense: h.dense, bm25: h.bm25 };
      });
    },
    maintain(engine, log) {
      const { passageSize, passageOverlap } = engine.passageSettings();
      const stale = store.documents.withOtherPassages(passageSize, passageOverlap);
      for (const id of stale) store.documents.repassage(id, passageSize, passageOverlap);
      if (stale.length) log(`re-split ${stale.length} document(s) into ${passageSize}-character passages`);
    }
  };
}

// What of a turn gets embedded: the question and the start of the answer.
const TURN_QUESTION_CHARS = 2000;
const TURN_ANSWER_CHARS = 6000;

/**
 * Past conversations: one unit per turn -- a question and the answer it
 * finally got. Scope: { userId, excludeChatId, folder }. A turn's answer can still
 * change (the run was going when it was last embedded), so it is mutable.
 */
export function chatsCorpus(store: Store): Corpus<ChatScope, TurnHit> {
  const turnText = (t: Turn) => `${t.question.slice(0, TURN_QUESTION_CHARS)}\n\n${t.answer.slice(0, TURN_ANSWER_CHARS)}`.trim();
  return {
    mutable: true,
    units: (chatId) => store.turns.forChat(chatId).map((t) => ({ id: t.id, text: turnText(t) })).filter((u) => u.text),
    ownersMissing: (key) => store.turns.chatsMissingVectors(key),
    candidates: ({ userId, excludeChatId, folder }) => store.turns.ids(userId, { excludeChatId, folder }),
    lexical: ({ userId, excludeChatId, folder }, query, { any }) => store.turns.lexicalScores(userId, query, { excludeChatId, folder, any }),
    hydrate(hits) {
      const turns = store.turns.byIds(hits.map((h) => h.id));
      return hits.filter((h) => turns.has(h.id)).map((h) => ({ ...turns.get(h.id)!, rank: h.rank, dense: h.dense, bm25: h.bm25 }));
    }
  };
}

/**
 * The retrieval engine for one running instance. `embedder` is null in
 * lexical mode; otherwise it is what loadEmbedder() returned (or a stand-in
 * with the same { key, embed } shape, which is how the tests stay offline).
 * Documents and chats are registered; `register` adds more.
 */
export class Retrieval {
  store: Store;
  cfg: Partial<RetrievalConfig>;
  mode: string;
  embedder: Embedder | null;
  corpora: Map<CorpusName, Corpus>;
  pending: Map<string, Promise<number>>;
  fallback: string | null = null;
  private backgroundIngest: Promise<void> | null = null;
  private ingestRetryAt = 0;
  private ingestOutage = false;

  constructor(store: Store, retrieval: Partial<RetrievalConfig>, embedder: Embedder | null = null) {
    this.store = store;
    this.cfg = retrieval;
    // 'auto' means whatever the embedder allows (resolveRetrieval decides at startup).
    const mode = retrieval.mode || 'lexical';
    this.mode = mode === 'auto' ? (embedder ? 'hybrid' : 'lexical') : mode;
    this.embedder = this.mode === 'lexical' ? null : embedder;
    if (this.mode !== 'lexical' && !this.embedder) throw new Error(`retrieval.mode '${this.mode}' needs an embedding model`);
    this.corpora = new Map();
    this.pending = new Map(); // "corpus:owner" -> in-flight ingestion, so a query can wait for it
    this.register(CORPUS.DOCUMENTS, documentsCorpus(store));
    this.register(CORPUS.CHATS, chatsCorpus(store));
    this.register(CORPUS.FILES, filesCorpus(store));
  }

  configure(retrieval: Partial<RetrievalConfig>, embedder: Embedder | null): void {
    this.cfg = retrieval;
    this.embedder = embedder;
    this.mode = embedder ? 'hybrid' : 'lexical';
    this.fallback = null;
    this.backgroundIngest = null;
    this.ingestRetryAt = 0;
    this.ingestOutage = false;
  }

  register(name: CorpusName, corpus: Corpus): this {
    this.corpora.set(name, corpus);
    return this;
  }

  #corpus(name: CorpusName): Corpus {
    const c = this.corpora.get(name);
    if (!c) throw new Error(`retrieval: no corpus "${name}"`);
    return c;
  }

  /**
   * Embeds whatever of one owner's units has no vectors for the current model
   * (or, for a mutable corpus, vectors of text that has since changed), and
   * drops vectors of units the owner no longer has. Idempotent: an owner that
   * is up to date costs nothing to ingest again.
   */
  ingest(name: CorpusName, ownerId: string): Promise<number> {
    const { embedder } = this;
    if (!embedder) return Promise.resolve(0);
    const corpus = this.#corpus(name);
    const tag = `${name}:${ownerId}:${embedder.key}`;
    if (this.pending.has(tag)) return this.pending.get(tag)!;
    const job = (async () => {
      const key = embedder.key;
      const units = corpus.units(ownerId).map((u) => ({ ...u, digest: corpus.mutable ? digestOf(u.text) : '' }));
      const have = this.store.embeddings.digests(name, ownerId, key);
      if ([...have.keys()].some((id) => !units.some((u) => u.id === id))) this.store.embeddings.dropStale(name, ownerId, units.map((u) => u.id));
      const missing = units.filter((u) => have.get(u.id) !== u.digest);
      if (!missing.length) return 0;
      const prefix = this.cfg.documentPrefix || '';
      const texts = missing.map((u) => prefix + u.text);
      const vecs = embedder.embedPassages
        ? await embedder.embedPassages(texts)
        : (await embedder.embed(texts)).map((v) => [v]);
      if (this.embedder !== embedder) return 0;
      // The owner may have been deleted while it was being embedded.
      const still = new Set(corpus.units(ownerId).map((u) => u.id));
      const rows = missing.map((u, i) => ({ unitId: u.id, digest: u.digest, vecs: vecs[i] })).filter((r) => still.has(r.unitId));
      if (rows.length) this.store.embeddings.put(name, ownerId, key, rows);
      return rows.length;
    })().finally(() => this.pending.delete(tag));
    this.pending.set(tag, job);
    return job;
  }

  /** Run at most one search-triggered ingest pass, backing off after failures. */
  private ingestInBackground(name: CorpusName, owners: string[], embedder: Embedder): void {
    if (!owners.length || this.backgroundIngest || Date.now() < this.ingestRetryAt) return;
    const job = (async () => {
      let embedded = 0;
      try {
        for (const owner of owners) {
          if (this.embedder !== embedder) return;
          embedded += await this.ingest(name, owner);
        }
        if (this.embedder !== embedder || !embedded) return;
        this.ingestRetryAt = 0;
        this.ingestOutage = false;
        if (this.fallback === 'Embedding provider unavailable; using lexical search') this.fallback = null;
      } catch {
        if (this.embedder !== embedder) return;
        this.ingestRetryAt = Date.now() + INGEST_FAILURE_COOLDOWN_MS;
        this.fallback = 'Embedding provider unavailable; using lexical search';
        if (!this.ingestOutage) log.warn(this.fallback);
        this.ingestOutage = true;
      }
    })().finally(() => { if (this.backgroundIngest === job) this.backgroundIngest = null; });
    this.backgroundIngest = job;
  }

  /**
   * Maintains corpora and indexes one owner at a time under the captured
   * embedder. A settings change stops the old pass before its next owner.
   */
  async backfill(log: (line: string) => void = () => {}): Promise<number> {
    for (const corpus of this.corpora.values()) corpus.maintain?.(this, log);
    const embedder = this.embedder;
    if (!embedder) return 0;
    let total = 0;
    for (const [name, corpus] of this.corpora) {
      let n = 0;
      for (const owner of corpus.ownersMissing(embedder.key)) {
        if (this.embedder !== embedder) return total;
        n += await this.ingest(name, owner);
      }
      if (n) log(`embedded ${n} ${name} unit(s) for ${this.mode} retrieval`);
      total += n;
    }
    return total;
  }

  /** The passage split new documents get. */
  passageSettings(): { passageSize: number; passageOverlap: number } {
    return { passageSize: this.cfg.passageSize ?? 1800, passageOverlap: this.cfg.passageOverlap ?? 200 };
  }

  /**
   * The best units of a corpus for a query, as that corpus hydrates them,
   * each with the scores that ranked it. Same call in every mode.
   */
  search(name: typeof CORPUS.DOCUMENTS, scope: DocumentScope, query: string, limit?: number): Promise<PassageHit[]>;
  search(name: typeof CORPUS.CHATS, scope: ChatScope, query: string, limit?: number): Promise<TurnHit[]>;
  search(name: typeof CORPUS.FILES, scope: FileScope, query: string, limit?: number): Promise<FilePageHit[]>;
  search(name: CorpusName, scope: unknown, query: string, limit?: number): Promise<unknown[]>;
  async search(name: CorpusName, scope: unknown, query: string, limit = 5): Promise<unknown[]> {
    const [hits] = await this.searchEach(name, [scope], query, limit);
    return hits;
  }

  /**
   * The same search over several scopes of one corpus, in scope order. The
   * query is embedded at most once for the whole call, however many scopes
   * need it (one request per embedder, not per scope).
   */
  searchEach(name: typeof CORPUS.DOCUMENTS, scopes: DocumentScope[], query: string, limit?: number): Promise<PassageHit[][]>;
  searchEach(name: CorpusName, scopes: unknown[], query: string, limit?: number): Promise<unknown[][]>;
  async searchEach(name: CorpusName, scopes: unknown[], query: string, limit = 5): Promise<unknown[][]> {
    const corpus = this.#corpus(name);
    if (!String(query ?? '').trim()) return scopes.map(() => []);
    const queryVectors = new Map<Embedder, Promise<Float32Array[] | null>>();
    const embedQuery = (embedder: Embedder): Promise<Float32Array[] | null> => {
      const known = queryVectors.get(embedder);
      if (known) return known;
      const { promise: timeout, resolve: expire } = Promise.withResolvers<null>();
      const timer = setTimeout(() => expire(null), QUERY_EMBED_TIMEOUT_MS);
      const pending = Promise.race([embedder.embed([query]), timeout]).finally(() => clearTimeout(timer));
      queryVectors.set(embedder, pending);
      return pending;
    };
    return Promise.all(scopes.map(scope => this.#searchScope(name, corpus, scope, query, limit, embedQuery)));
  }

  async #searchScope(name: CorpusName, corpus: Corpus, scope: unknown, query: string, limit: number,
    embedQuery: (embedder: Embedder) => Promise<Float32Array[] | null>): Promise<unknown[]> {
    const lexicalSearch = () => {
      const hits = [...corpus.lexical(scope, query, { any: false })]
        .sort((a, b) => b[1] - a[1]).slice(0, limit)
        .map(([id, s]) => ({ id, rank: s, dense: null, bm25: s }));
      return corpus.hydrate(hits, scope);
    };
    if (this.mode === 'lexical') return lexicalSearch();
    try {
    const embedder = this.embedder!;
    this.ingestInBackground(name, corpus.ownersOf?.(scope) || [], embedder);
    const ids = corpus.candidates(scope);
    if (!ids.length) return [];
    if (this.embedder !== embedder) return lexicalSearch();
    const vectors = this.store.embeddings.vectors(name, embedder.key, ids);
    if (!vectors.size) return lexicalSearch();
    const result = await embedQuery(embedder);
    if (this.embedder !== embedder) return lexicalSearch();
    if (!result) {
      this.fallback = 'Embedding provider timed out; using lexical search';
      embedder.queryTimedOut?.();
      this.ingestOutage = true;
      return lexicalSearch();
    }
    const [q] = result;
    const dense = ids.map((id) => (vectors.has(id) ? Math.max(...vectors.get(id)!.map((v) => cosine(q, v))) : -1));
    const lexical = corpus.lexical(scope, query, { any: true });
    const bm25 = ids.map((id) => lexical.get(id) ?? 0);
    const denseWeight = this.mode === 'dense' ? 1 : (this.cfg.denseWeight ?? 0.5);
    const hits = fuse(bm25, dense, { denseWeight, k: this.cfg.rrfK ?? 60 })
      .slice(0, limit)
      .map(({ index, rrf, dense: d, bm25: b }) => ({ id: ids[index], rank: rrf, dense: d, bm25: b }));
      // A query that just embedded proves the provider is back, unless a passage pass is still cooling down.
      if (this.ingestRetryAt === 0) { this.ingestOutage = false; this.fallback = null; }
    return corpus.hydrate(hits, scope);
    } catch {
      this.fallback = 'Embedding provider unavailable; using lexical search';
      if (!this.ingestOutage) log.warn(this.fallback);
      this.ingestOutage = true;
      return lexicalSearch();
    }
  }
}
