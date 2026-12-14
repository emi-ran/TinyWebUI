/**
 * The settings draft: the Models, Model defaults and Chat behaviour pages all
 * edit this one object, so moving between them loses nothing and one Save
 * writes it all. Built from
 * /api/config, turned back into a config patch on save. Keys are write-only:
 * a blank key field means "keep it".
 */
import { newId } from '../../core/id.ts';
import { t } from '../../i18n/i18n.ts';
import * as SETTING from '../../../../shared/settings.ts';
import { RESEARCH_SEARCH_PROVIDERS } from '../../../../shared/research.ts';
import { LEVEL_NAMES } from '../../chat/composer/levels.ts';
import type { ConfigReply, ConnectorView, ModelEntryView } from '../../../../shared/api.ts';

/** What a Save posts to /api/config: the keys that change, each as the server checks it. */
export type ConfigPatch = Record<string, unknown>;

// The values come from shared/settings.ts, which the server validates
// against; a label is required for each (Record<T, string>), so a value added
// there does not compile here until it reads as something.
const options = <T extends string>(values: readonly T[], labels: Record<T, string>): [string, string][] =>
  values.map((v) => [v, labels[v]]);

export const CACHE_MODES = options(SETTING.CACHE_MODES, {
  auto: t('Automatic'), implicit: t('Stable prefix only'), explicit: t('Anthropic cache_control'), rolling: t('OpenRouter automatic'), off: t('Off')
});
export const CACHE_TTLS = options(SETTING.CACHE_TTLS, { '5m': t('5 minutes'), '1h': t('1 hour') });
export const REASONING_REPLAY = options(SETTING.REASONING_REPLAYS, {
  auto: t('Automatic'), omit: t('Never'), reasoning_content: 'reasoning_content', reasoning_details: 'reasoning_details'
});
export const LEVELS = options(SETTING.THINKING_CHOICES, LEVEL_NAMES);
export const TOOL_APPROVALS = options(SETTING.TOOL_APPROVALS, { writes: t('MCP tools that write'), all: t('Every MCP tool call'), off: t('Never ask') });
export const IMAGE_SIZES = options(SETTING.IMAGE_SIZES, { auto: t('Automatic'), '1024x1024': '1024 × 1024', '1536x1024': '1536 × 1024', '1024x1536': '1024 × 1536' });
export const IMAGE_QUALITIES = options(SETTING.IMAGE_QUALITIES, { auto: t('Automatic'), low: t('Low'), medium: t('Medium'), high: t('High'), standard: t('Standard'), hd: 'HD' });
export const IMAGE_BACKGROUNDS = options(SETTING.IMAGE_BACKGROUNDS, { auto: t('Automatic'), transparent: t('Transparent'), opaque: t('Opaque') });
export const IMAGE_DETAILS = options(SETTING.IMAGE_DETAILS, { auto: t('Automatic'), low: t('Low'), high: t('High') });
export const IMAGE_FORMATS = options(SETTING.IMAGE_FORMATS, { png: 'PNG', jpeg: 'JPEG', webp: 'WebP' });
export const RESEARCH_PROVIDERS = options(RESEARCH_SEARCH_PROVIDERS, { tinyfish: t('TinyFish (default)'), tavily: 'Tavily', model: t('Model’s own search (no key)') });
// How the level reaches the provider; 'auto' guesses from the endpoint (thinkingStyle in harness/provider.ts).
export const SENDS = options(SETTING.THINKING_SENDS, {
  auto: t('Auto: guess from the endpoint'),
  effort: t('reasoning_effort (OpenAI, Gemini, Ollama, vLLM)'),
  openrouter: t('reasoning.effort (OpenRouter)'),
  anthropic: t('thinking budget (Anthropic)'),
  switch: t('enable_thinking on/off (Qwen-style local templates)')
});

/**
 * The settings a model may override. Each inherits the global value of the
 * same key (on "Model defaults") while blank.
 */
export type OverrideSpec = { key: 'systemPrompt' | 'temperature' | 'maxTokens' | 'maxToolRounds' | 'cacheMode' | 'cacheTtl' | 'reasoningReplay' | 'extraBody', section: string, label: string, type: 'textarea' | 'number' | 'select' | 'json', note?: string, attrs?: Record<string, number>, options?: [string, string][] };
export const OVERRIDES: OverrideSpec[] = [
  { key: 'systemPrompt', section: 'Prompt', label: t('System prompt'), type: 'textarea', note: t('Replaces the default prompt for this model.') },
  { key: 'temperature', section: 'Sampling', label: t('Temperature'), type: 'number', attrs: { step: 0.1, min: 0, max: 2 } },
  { key: 'maxTokens', section: 'Sampling', label: t('Max output tokens'), type: 'number', attrs: { min: 1 } },
  { key: 'maxToolRounds', section: 'Tools', label: t('Max tool turns'), type: 'number', attrs: { min: 1, max: 50 }, note: t('Tool calls allowed per reply.') },
  { key: 'cacheMode', section: 'Caching', label: t('Cache style'), type: 'select', options: CACHE_MODES },
  { key: 'cacheTtl', section: 'Caching', label: t('Prompt cache lifetime'), type: 'select', options: CACHE_TTLS },
  { key: 'reasoningReplay', section: 'Advanced', label: t('Replay past reasoning'), type: 'select', options: REASONING_REPLAY },
  { key: 'extraBody', section: 'Advanced', label: t('Extra request body (JSON)'), type: 'json', note: t('Merged over the default body.') }
];
export const SECTIONS = ['Prompt', 'Sampling', 'Tools', 'Caching', 'Advanced'];

export type ConnectorDraft = {
  key: string, id: string, savedId: string, label: string, baseUrl: string,
  apiKey: string, clearKey: boolean, hasApiKey: boolean, keyHint: string
};
export type ModelDraft = {
  key: string, id: string, label: string, description: string, model: string, connector: string,
  enabled: boolean, images: boolean, tools: boolean,
  overrides: Record<string, string>,
  thinking: { level: string, send: string, picks: string[] }
};

/** The form fields, kept as the strings their inputs hold until a patch is built. */
export type Form = Record<string, string>;

export type Draft = {
  form: Form,
  connectors: ConnectorDraft[],
  models: ModelDraft[],
  /** Whether the top-level endpoint serves anything (set in code or the environment). */
  defaultEndpoint: boolean,
  defaultKey: { set: boolean, hint: string }
};

const str = (v: unknown, fallback = '') => (v == null ? fallback : String(v));

export function connectorDraft(c: Partial<ConnectorView> = {}): ConnectorDraft {
  return { key: newId(), id: c.id || '', savedId: c.id || '', label: c.label || '', baseUrl: c.baseUrl || '', apiKey: '', clearKey: false, hasApiKey: Boolean(c.hasApiKey), keyHint: c.keyHint || '' };
}

export function modelDraft(m: Partial<ModelEntryView> = {}): ModelDraft {
  const overrides: Record<string, string> = {};
  for (const spec of OVERRIDES) {
    const v = m[spec.key];
    overrides[spec.key] = v == null ? '' : spec.type === 'json' ? JSON.stringify(v, null, 2) : String(v);
  }
  const t = m.thinking;
  return {
    key: newId(), id: m.id || '', label: m.label || '', description: m.description || '', model: m.model || '', connector: m.connector || '',
    enabled: m.enabled !== false,
    // On unless switched off. An older entry's tags without `vision` meant
    // images off, and still do (takesImages in config/models.ts).
    images: m.images ?? !(m.tags?.length && !m.tags.includes('vision')),
    tools: m.tools !== false,
    overrides,
    // A model without thinking settings starts with Default ticked, so offering
    // a level keeps it; a saved fixed level (no choices) stays fixed.
    thinking: { level: t?.default || 'provider', send: t?.send || 'auto', picks: t ? [...(t.choices || [])] : ['provider'] }
  };
}

export function fromConfig(cfg: ConfigReply): Draft {
  const form: Form = {
    systemPrompt: str(cfg.systemPrompt),
    model: str(cfg.model),
    imageModel: str(cfg.imageModel),
    imageBaseUrl: str(cfg.imageBaseUrl),
    imageApiKey: '',
    clearImageApiKey: 'false',
    transcriptionModel: str(cfg.transcriptionModel),
    transcriptionLanguage: str(cfg.transcriptionLanguage),
    transcriptionBaseUrl: str(cfg.transcriptionBaseUrl),
    transcriptionApiKey: '',
    speechModel: str(cfg.speechModel), speechBaseUrl: str(cfg.speechBaseUrl), speechApiKey: '', clearSpeechApiKey: 'false',
    liveModel: str(cfg.liveModel), liveVoice: str(cfg.liveVoice), liveInstructions: str(cfg.liveInstructions),
    liveBaseUrl: str(cfg.liveBaseUrl), liveApiKey: '', clearLiveApiKey: 'false',
    researchSearchProvider: str(cfg.researchSearchProvider, 'tinyfish'),
    tinyfishApiKey: '', clearTinyfishApiKey: 'false',
    tavilyApiKey: '', clearTavilyApiKey: 'false',
    clearTranscriptionApiKey: 'false',
    r2Endpoint: str(cfg.r2Endpoint), r2Bucket: str(cfg.r2Bucket),
    r2AccessKeyId: '', clearR2AccessKeyId: 'false', r2SecretAccessKey: '', clearR2SecretAccessKey: 'false',
    r2ThresholdMb: str(cfg.r2ThresholdMb, '10'), storageQuotaMb: str(cfg.storageQuotaMb, '0'),
    fileMaxMb: str(cfg.fileMaxMb, '100'), pdfMaxPages: str(cfg.pdfMaxPages, '1000'), pdfAutoReadPages: str(cfg.pdfAutoReadPages, '30'),
    keepOriginalImages: String(cfg.keepOriginalImages === true), documentModel: str(cfg.documentModel),
    documentModelBaseUrl: str(cfg.documentModelBaseUrl), documentModelApiKey: '', clearDocumentModelApiKey: 'false',
    embeddingBaseUrl: str(cfg.embeddingBaseUrl),
    embeddingApiKey: '',
    clearEmbeddingApiKey: 'false',
    embeddingModel: str(cfg.embeddingModel),
    embeddingDimensions: str(cfg.embeddingDimensions),
    embeddingSearch: String(cfg.embeddingSearch === true),
    embeddingMemory: String(cfg.embeddingMemory === true),
    memoryEnabled: String(cfg.memoryEnabled === true),
    profileMemoryLimit: str(cfg.profileMemoryLimit, '16000'),
    imageSize: str(cfg.imageSize, 'auto'),
    imageQuality: str(cfg.imageQuality, 'auto'),
    imageBackground: str(cfg.imageBackground, 'auto'),
    imageDetail: str(cfg.imageDetail, 'high'),
    imageFormat: str(cfg.imageFormat, 'png'),
    temperature: str(cfg.temperature),
    maxTokens: str(cfg.maxTokens),
    maxToolRounds: str(cfg.maxToolRounds),
    askUserTimeoutSeconds: str(cfg.askUserTimeoutSeconds, '120'),
    cacheTtl: str(cfg.cacheTtl, '5m'),
    compactThreshold: str(cfg.compactThreshold, '0'),
    keepTurns: str(cfg.keepTurns, '2'),
    maxInlineChars: str(cfg.maxInlineChars, '0'),
    maxTurnChars: str(cfg.maxTurnChars, '0'),
    compactMinSaved: str(cfg.compactMinSaved, '0'),
    maxHistoryTokens: str(cfg.maxHistoryTokens, '0'),
    cacheMode: str(cfg.cacheMode, 'auto'),
    timezone: str(cfg.timezone),
    baseUrl: str(cfg.baseUrl),
    apiKey: '',
    llmCompaction: String(cfg.llmCompaction !== false),
    autoTitle: String(cfg.autoTitle !== false),
    compactionMaxTokens: str(cfg.compactionMaxTokens, '8192'),
    expandCharBudget: str(cfg.expandCharBudget, '8000'),
    cache: String(cfg.cache !== false),
    reasoningReplay: str(cfg.reasoningReplay, 'auto'),
    extraBody: Object.keys(cfg.extraBody || {}).length ? JSON.stringify(cfg.extraBody, null, 2) : ''
  };
  return {
    form,
    connectors: (cfg.connectors || []).map(connectorDraft),
    models: (cfg.models || []).map(modelDraft),
    defaultEndpoint: Boolean(cfg.usesDefaultEndpoint),
    defaultKey: { set: Boolean(cfg.hasApiKey), hint: cfg.keyHint || '' }
  };
}

// A number input's v-model holds a number once typed in, a string before: read both.
const text = (v: unknown) => (v == null ? '' : String(v));
const num = (v: unknown) => (text(v).trim() === '' ? null : Number(v));

function readConnector(c: ConnectorDraft) {
  return {
    id: c.id.trim(),
    ...(c.label.trim() ? { label: c.label.trim() } : {}),
    baseUrl: c.baseUrl.trim(),
    // undefined keeps the stored key on the server; null clears it.
    ...(c.apiKey ? { apiKey: c.apiKey } : c.clearKey ? { apiKey: null } : {})
  };
}

/** The levels a model offers: every ticked one, and its default always. */
export const pickedLevels = (t: ModelDraft['thinking']) => LEVELS.map(([v]) => v).filter((v) => t.picks.includes(v) || v === t.level);

function readThinking(t: ModelDraft['thinking']) {
  const choices = pickedLevels(t);
  // Only the provider's default: nothing to pick or send, so no settings at all.
  if (choices.every((v) => v === 'provider')) return undefined;
  return { default: t.level, ...(choices.length > 1 ? { choices } : {}), ...(t.send !== 'auto' ? { send: t.send } : {}) };
}

function readModel(m: ModelDraft) {
  const name = m.id.trim();
  const out: ConfigPatch = {
    id: name,
    ...(m.label.trim() ? { label: m.label.trim() } : {}),
    ...(m.description.trim() ? { description: m.description.trim() } : {}),
    ...(m.model.trim() ? { model: m.model.trim() } : {}),
    ...(m.connector ? { connector: m.connector } : {})
  };
  if (!m.images) out.images = false;
  if (!m.tools) out.tools = false;
  if (!m.enabled) out.enabled = false;
  for (const spec of OVERRIDES) {
    const raw = text(m.overrides[spec.key]).trim();
    if (raw === '') continue;
    if (spec.type === 'number') out[spec.key] = Number(raw);
    else if (spec.type === 'json') {
      let v;
      try { v = JSON.parse(raw); } catch (err) { throw new Error(t('model "{name}" {field}: {error}', { name, field: spec.label, error: err.message })); }
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(t('model "{name}" {field} must be a JSON object', { name, field: spec.label }));
      out[spec.key] = v;
    } else out[spec.key] = spec.key === 'systemPrompt' ? m.overrides[spec.key] : raw;
  }
  const think = readThinking(m.thinking);
  if (think) out.thinking = think;
  return out;
}

/** The config patch the draft holds. Throws on bad JSON. */
export function buildPatch(d: Draft, { admin, lockedKeys }: { admin: boolean, lockedKeys: Set<string> }): ConfigPatch {
  const f = d.form;
  const patch: ConfigPatch = {
    systemPrompt: f.systemPrompt,
    model: (f.model || '').trim(),
    imageModel: (f.imageModel || '').trim(),
    transcriptionModel: (f.transcriptionModel || '').trim(),
    speechModel: (f.speechModel || '').trim(),
    transcriptionLanguage: (f.transcriptionLanguage || '').trim(),
    liveModel: (f.liveModel || '').trim(), liveVoice: (f.liveVoice || '').trim(), liveInstructions: f.liveInstructions || '',
    imageSize: f.imageSize,
    imageQuality: f.imageQuality,
    imageBackground: f.imageBackground,
    imageDetail: f.imageDetail,
    imageFormat: f.imageFormat,
    temperature: num(f.temperature),
    maxTokens: num(f.maxTokens),
    maxToolRounds: Number(f.maxToolRounds) || 12,
    askUserTimeoutSeconds: Math.max(0, Math.round(Number(f.askUserTimeoutSeconds) || 0)),
    cacheTtl: f.cacheTtl,
    compactThreshold: Number(f.compactThreshold) || 0,
    keepTurns: Number(f.keepTurns) || 2,
    maxInlineChars: Number(f.maxInlineChars) || 0,
    maxTurnChars: Number(f.maxTurnChars) || 0,
    compactMinSaved: Number(f.compactMinSaved) || 0,
    maxHistoryTokens: Number(f.maxHistoryTokens) || 0,
    cacheMode: f.cacheMode,
    // toolApproval is not here: the MCP page saves it as it changes, and a
    // stale copy in the draft would undo that on the next Save.
    timezone: f.timezone
  };
  if (admin) {
    const catalog = { connectors: d.connectors.map(readConnector), models: d.models.map(readModel) };
    // A default that is no longer an enabled entry (renamed, removed, or none
    // picked yet) becomes the first enabled one, as the server would read it.
    const on = catalog.models.filter((m) => m.enabled !== false);
    const first = on[0];
    if (first && !on.some((m) => m.id === patch.model || (m.model || m.id) === patch.model)) patch.model = first.id;
    Object.assign(patch, {
      imageBaseUrl: (f.imageBaseUrl || '').trim(),
      ...(f.clearImageApiKey === 'true' ? { imageApiKey: null } : f.imageApiKey ? { imageApiKey: f.imageApiKey } : {}),
      transcriptionBaseUrl: (f.transcriptionBaseUrl || '').trim(),
      speechBaseUrl: (f.speechBaseUrl || '').trim(),
      ...(f.clearSpeechApiKey === 'true' ? { speechApiKey: null } : f.speechApiKey ? { speechApiKey: f.speechApiKey } : {}),
      liveBaseUrl: (f.liveBaseUrl || '').trim(),
      ...(f.clearLiveApiKey === 'true' ? { liveApiKey: null } : f.liveApiKey ? { liveApiKey: f.liveApiKey } : {}),
      researchSearchProvider: f.researchSearchProvider || 'tinyfish',
      ...(f.clearTinyfishApiKey === 'true' ? { tinyfishApiKey: null } : f.tinyfishApiKey ? { tinyfishApiKey: f.tinyfishApiKey } : {}),
      ...(f.clearTavilyApiKey === 'true' ? { tavilyApiKey: null } : f.tavilyApiKey ? { tavilyApiKey: f.tavilyApiKey } : {}),
      ...(f.clearTranscriptionApiKey === 'true' ? { transcriptionApiKey: null } : f.transcriptionApiKey ? { transcriptionApiKey: f.transcriptionApiKey } : {}),
      r2Endpoint: (f.r2Endpoint || '').trim(), r2Bucket: (f.r2Bucket || '').trim(),
      ...(f.clearR2AccessKeyId === 'true' ? { r2AccessKeyId: null } : f.r2AccessKeyId ? { r2AccessKeyId: f.r2AccessKeyId } : {}),
      ...(f.clearR2SecretAccessKey === 'true' ? { r2SecretAccessKey: null } : f.r2SecretAccessKey ? { r2SecretAccessKey: f.r2SecretAccessKey } : {}),
      r2ThresholdMb: Number(f.r2ThresholdMb), storageQuotaMb: Number(f.storageQuotaMb),
      fileMaxMb: Number(f.fileMaxMb), pdfMaxPages: Number(f.pdfMaxPages), pdfAutoReadPages: Number(f.pdfAutoReadPages),
      keepOriginalImages: f.keepOriginalImages === 'true', documentModel: (f.documentModel || '').trim(),
      documentModelBaseUrl: (f.documentModelBaseUrl || '').trim(),
      ...(f.clearDocumentModelApiKey === 'true' ? { documentModelApiKey: null } : f.documentModelApiKey ? { documentModelApiKey: f.documentModelApiKey } : {}),
      embeddingBaseUrl: (f.embeddingBaseUrl || '').trim(),
      ...(f.clearEmbeddingApiKey === 'true' ? { embeddingApiKey: null } : f.embeddingApiKey ? { embeddingApiKey: f.embeddingApiKey } : {}),
      embeddingModel: (f.embeddingModel || '').trim(),
      embeddingDimensions: num(f.embeddingDimensions),
      embeddingSearch: f.embeddingSearch === 'true',
      embeddingMemory: f.embeddingMemory === 'true',
      memoryEnabled: f.memoryEnabled === 'true',
      profileMemoryLimit: Number(f.profileMemoryLimit),
      // The top-level endpoint only while it is shown; saving it otherwise
      // would bring the card back with nothing on it.
      ...(d.defaultEndpoint ? { baseUrl: (f.baseUrl || '').trim(), ...(f.apiKey ? { apiKey: f.apiKey } : {}) } : {}),
      llmCompaction: f.llmCompaction === 'true',
      autoTitle: f.autoTitle === 'true',
      compactionMaxTokens: Number(f.compactionMaxTokens) || 8192,
      expandCharBudget: Number(f.expandCharBudget) || 0,
      cache: f.cache === 'true',
      reasoningReplay: f.reasoningReplay,
      extraBody: (f.extraBody || '').trim() ? JSON.parse(f.extraBody || "{}") : {},
      ...catalog
    });
  }
  for (const k of lockedKeys) delete patch[k];
  return patch;
}

/** What a model's connection select offers: the connectors, the default endpoint when it serves, and its own value. */
export function connectorChoices(d: Draft, current: string): { value: string, label: string }[] {
  const ids = d.connectors.map((c) => c.id.trim()).filter(Boolean);
  const keepDefault = d.defaultEndpoint || (current === '' && !ids.length);
  return [
    ...(keepDefault ? [{ value: '', label: t('Default connection') }] : []),
    ...[...new Set([...ids, ...(current && !ids.includes(current) ? [current] : [])])].map((id) => ({ value: id, label: id }))
  ];
}

/**
 * What a Save sends: only the keys this draft changed since its page opened
 * (`base`, the patch the config made then). Sending the whole form would put
 * back every key someone else changed meanwhile, in another tab, as another
 * admin, or in the config file. `latest` is the config as it is now: a key
 * both sides changed, to different values, is a clash, which the caller shows
 * before overwriting it.
 */
export function changedPatch(next: ConfigPatch, base: ConfigPatch, latest: ConfigPatch): { patch: ConfigPatch, clashes: string[] } {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const patch: ConfigPatch = {};
  const clashes: string[] = [];
  // Only keys the draft sends: one it leaves out (an API key never typed, the
  // endpoint while its card is hidden) means "keep", as it always did.
  for (const key of Object.keys(next)) {
    if (same(next[key], base[key])) continue;
    if (!same(latest[key], base[key]) && !same(latest[key], next[key])) clashes.push(key);
    patch[key] = next[key];
  }
  return { patch, clashes };
}

/** A config key as words, for a message that names it: compactThreshold -> "compact threshold". */
export const keyWords = (key: string) => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
