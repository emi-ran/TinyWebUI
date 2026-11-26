import { createHash } from 'node:crypto';
import { diagnosticContext, httpReason, outageLogger, transportReason } from '../provider_diagnostics.ts';
import type { Config } from '../config/config.ts';

export interface Embedder {
  key: string;
  embed(texts: string[]): Promise<Float32Array[]>;
  embedPassages?(texts: string[]): Promise<Float32Array[][]>;
  dim?: number;
  close?(): void;
  queryTimedOut?(): void;
}

type EmbeddingSettings = Pick<Config, 'embeddingBaseUrl' | 'embeddingApiKey' | 'embeddingModel' | 'embeddingDimensions'>;
const BATCH_SIZE = 32;
const CONCURRENCY = 2;
const TIMEOUT_MS = 8000;
let active = 0;
const queue: (() => void)[] = [];
const acquire = async () => {
  if (active >= CONCURRENCY) { const { promise, resolve } = Promise.withResolvers<void>(); queue.push(resolve); await promise; }
  else active++;
};
const release = () => { const next = queue.shift(); if (next) next(); else active--; };

/** Credentials never enter the vector-space key or errors. */
export function createRemoteEmbedder(cfg: EmbeddingSettings): Embedder | null {
  if (!cfg.embeddingBaseUrl || !cfg.embeddingModel) return null;
  let url: URL;
  try {
    url = new URL(cfg.embeddingBaseUrl.replace(/\/+$/, '') + '/embeddings');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null;
  } catch { return null; }
  const key = createHash('sha256').update(JSON.stringify([url.href, cfg.embeddingModel, cfg.embeddingDimensions])).digest('hex');
  const outage = outageLogger('retrieval');
  const batch = async (input: string[]): Promise<Float32Array[]> => {
    await acquire();
    try {
      try {
      for (let attempt = 0; attempt < 3; attempt++) {
        let response: Response;
        try {
          response = await fetch(url, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS),
            headers: { 'content-type': 'application/json', ...(cfg.embeddingApiKey ? { authorization: `Bearer ${cfg.embeddingApiKey}` } : {}) },
            body: JSON.stringify({ model: cfg.embeddingModel, input, ...(cfg.embeddingDimensions !== null ? { dimensions: cfg.embeddingDimensions } : {}) })
          });
        } catch (error) { throw new Error(transportReason(error)); }
        if (!response.ok) {
          if ((response.status === 429 || response.status >= 500) && attempt < 2) {
            await response.body?.cancel();
            const { promise, resolve } = Promise.withResolvers<void>(); setTimeout(resolve, 200 * 2 ** attempt); await promise;
            continue;
          }
          throw new Error(await httpReason(response, [cfg.embeddingApiKey, ...input]));
        }
        let data: unknown;
        try { data = await response.json(); } catch (error) { throw new Error(error instanceof SyntaxError ? 'invalid JSON' : transportReason(error)); }
        if (!data || typeof data !== 'object' || !('data' in data) || !Array.isArray(data.data) || data.data.length !== input.length) throw new Error('invalid response: data count');
        const rows: { index: number; vector: number[] }[] = [];
        for (const [position, row] of (data.data as unknown[]).entries()) {
          const fields = row && typeof row === 'object'
            ? Object.entries(row).map(([name, value]) => `${name.replace(/[^a-zA-Z0-9_]/g, '?').slice(0, 50)}:${Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value}`).join(', ')
            : `row:${row === null ? 'null' : typeof row}`;
          if (!row || typeof row !== 'object') throw new Error(`invalid response: bad index (${fields})`);
          const index = 'index' in row ? row.index : position;
          if (typeof index !== 'number') throw new Error(`invalid response: bad index (${fields})`);
          if (!('embedding' in row) || !Array.isArray(row.embedding) || !row.embedding.length || !row.embedding.every((n: unknown) => typeof n === 'number' && Number.isFinite(n))) throw new Error(`invalid response: bad vector (${fields})`);
          rows.push({ index, vector: row.embedding });
        }
        rows.sort((a, b) => a.index - b.index);
        const dim = rows[0].vector.length;
        if (rows.some((row, i) => row.index !== i || row.vector.length !== dim) || (cfg.embeddingDimensions !== null && cfg.embeddingDimensions !== dim)) throw new Error('invalid response: indices or dimensions');
        outage.recovery();
        return rows.map((row) => Float32Array.from(row.vector));
      }
      throw new Error('embedding provider request failed');
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error';
        outage.failure(`Embedding provider unavailable; ${diagnosticContext(url, cfg.embeddingModel, [cfg.embeddingApiKey])} batch=${input.length}: ${reason}`, reason);
        throw error;
      }
    } finally { release(); }
  };
  return {
    key,
    queryTimedOut() { outage.failure(`Embedding provider unavailable; ${diagnosticContext(url, cfg.embeddingModel, [cfg.embeddingApiKey])} batch=1: query timeout after 1000 ms`); },
    ...(cfg.embeddingDimensions !== null ? { dim: cfg.embeddingDimensions } : {}),
    async embed(texts) {
      const batches: string[][] = [];
      for (let i = 0; i < texts.length; i += BATCH_SIZE) batches.push(texts.slice(i, i + BATCH_SIZE));
      return (await Promise.all(batches.map(batch))).flat();
    }
  };
}
