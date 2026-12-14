import { FEATURE } from '../../shared/features.ts';
import { RESEARCH_LIMITS, type ResearchMode, type ResearchLimits } from '../../shared/research.ts';
import { featuresFor, modelsFor, resolveAccess, roleSettingsFor } from '../access/policy.ts';
import type { Config } from '../config/config.ts';
import { effectiveConfig, enabledEntries, findEntry, isClosed, type ModelEntry } from '../config/models.ts';
import type { Usage } from '../harness/types.ts';
import { HttpError } from '../http.ts';
import type { Store } from '../store/index.ts';

export type Owner = string | null;
export interface ResearchDeps {
  store: Store;
  config(): Config;
  modelFor(owner: Owner, role: string | null): string;
  model?: ResearchModel;
  web?: Pick<typeof import('./web/index.ts'), 'searchWeb' | 'searchScholar' | 'readPage'>;
}
export type Stage = 'plan' | 'search' | 'read' | 'review' | 'write' | 'check';
export interface ModelRequest {
  stage: Stage; model: string; system: string; input: string; maxTokens: number; signal: AbortSignal;
}
export type ResearchModel = (req: ModelRequest) => Promise<{ data: unknown; usage?: Usage }>;

/** Catalog models this person may name for a research; empty without a catalog. */
export function choosable(deps: ResearchDeps, owner: Owner): { id: string; name: string }[] {
  const cfg = deps.config();
  const allowed = modelsFor(cfg, owner ? deps.store.users.get(owner)?.role ?? null : null);
  return enabledEntries(cfg).filter((e: ModelEntry) => allowed === '*' || allowed.includes(e.id))
    .map((e: ModelEntry) => ({ id: e.id, name: e.label || e.model || e.id }));
}

export function settings(deps: ResearchDeps, owner: Owner, mode: ResearchMode, picked?: { main: string; reader?: string }) {
  const cfg = deps.config();
  const user = owner ? deps.store.users.get(owner) : null;
  const role = user?.role ?? null;
  if ((owner !== null && user?.status !== 'approved') || !featuresFor(cfg, role).has(FEATURE.DEEP_RESEARCH))
    throw new HttpError(403, 'feature_disabled');
  const policy = resolveAccess(cfg).roles[role ?? 'admin']?.research ?? {};
  if (mode === 'deep' && policy.allowDeep === false) throw new HttpError(403, 'deep_disabled');
  const limits = { ...RESEARCH_LIMITS[mode] };
  for (const key of ['timeMs', 'tokens', 'pages', 'searches'] as const)
    limits[key] = Math.min(limits[key], policy[key] ?? Infinity);
  limits.daily = policy.daily ?? limits.daily;
  // The soft target must come before the hard ceiling when a role lowers the ceiling.
  limits.targetMs = Math.min(limits.targetMs, Math.floor(limits.timeMs * 0.75));
  const allowed = modelsFor(cfg, role);
  // A role's research model is the administrator's limit and wins over the person's choice.
  const main = policy.model ?? picked?.main ?? deps.modelFor(owner, role);
  function resolve(key: string): Config {
    const id = findEntry(cfg, key)?.id ?? key;
    if (!id || (isClosed(cfg) && !findEntry(cfg, key)) || (allowed !== '*' && !allowed.includes(id)))
      throw new HttpError(403, 'research_model_unavailable');
    return effectiveConfig(cfg, id, roleSettingsFor(cfg, role, id));
  }
  const searchProvider = cfg.researchSearchProvider || 'tinyfish';
  // 'model' searches with the model's own hosted tool; a TinyFish key, when there is one, backs it up.
  const apiKey = searchProvider === 'tinyfish' ? cfg.tinyfishApiKey : searchProvider === 'tavily' ? cfg.tavilyApiKey : '';
  const fallbackApiKey = searchProvider === 'tavily' ? '' : cfg.tinyfishApiKey;
  return { limits, main: resolve(main), reader: resolve(policy.readerModel ?? picked?.reader ?? main), searchProvider, apiKey, fallbackApiKey };
}

export function restrict(limits: ResearchLimits, current: ResearchLimits): void {
  for (const key of ['targetMs', 'timeMs', 'tokens', 'pages', 'searches'] as const)
    limits[key] = Math.min(limits[key], current[key]);
  limits.daily = current.daily;
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
export function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
export function strings(value: unknown, max: number, length: number): string[] {
  return Array.isArray(value) ? value.map(x => clean(x, length)).filter(Boolean).slice(0, max) : [];
}

/** Parse a JSON object from real LLM output that may wrap it in think tags, fences, or prose. */
export function parseModelJson(raw: string): unknown {
  const stripped = raw.replace(/<\s*think\b[^>]*>[\s\S]*?<\/\s*think\s*>/gi, '').trim();
  if (!stripped) return undefined;
  const tryParse = (s: string) => {
    try {
      const v = JSON.parse(s);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
    } catch { return undefined; }
  };
  const direct = tryParse(stripped);
  if (direct) return direct;
  const fenced = stripped.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed) return parsed;
  }
  for (let start = stripped.indexOf('{'); start !== -1; start = stripped.indexOf('{', start + 1)) {
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < stripped.length; i++) {
      const ch = stripped[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        depth++;
      } else if (ch === '}' && --depth === 0) {
        const parsed = tryParse(stripped.slice(start, i + 1));
        if (parsed) return parsed;
        break;
      }
    }
  }
  return undefined;
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => { clearTimeout(t); reject(signal.reason); };
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** No harness, tool registry, histories, operator prompt or arbitrary extraBody. A web page is data. */
export function provider(cfg: Config): ResearchModel {
  const endpoint = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  let jsonMode = true;
  return async ({ stage, model, system, input, maxTokens, signal }) => {
    let retriedTransient = false;
    for (;;) {
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal,
        headers: { 'content-type': 'application/json', ...(cfg.apiKey ? { authorization: 'Bearer ' + cfg.apiKey } : {}) },
        body: JSON.stringify({
          model, max_tokens: maxTokens, stream: false,
          // The hosted search tool cannot be combined with JSON mode.
          ...(stage === 'search' ? { tools: [{ type: 'web_search' }] } : jsonMode ? { response_format: { type: 'json_object' } } : {}),
          ...(cfg.extraBody?.provider ? { provider: cfg.extraBody.provider } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content: input }]
        })
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (stage !== 'search' && jsonMode && (response.status === 400 || response.status === 422)) {
          jsonMode = false;
          continue;
        }
        if (!retriedTransient && (response.status === 429 || response.status >= 500)) {
          retriedTransient = true;
          await pause(400, signal);
          continue;
        }
        throw new Error('Model request failed');
      }
      const body = object(await response.json());
      const choice = Array.isArray(body.choices) ? object(body.choices[0]) : {};
      const content = clean(object(choice.message).content, 400_000);
      return { data: parseModelJson(content), usage: object(body.usage) };
    }
  };
}
