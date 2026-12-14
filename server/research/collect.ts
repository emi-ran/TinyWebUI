import { createHash } from 'node:crypto';
import type { PlanDraft, ResearchRun, ResearchSource, ResearchTask } from '../../shared/research.ts';
import type { ScholarHit, PageContent } from './web/index.ts';
import { BudgetExceeded, type Job, type ResearchPool } from './job.ts';
import { choosable, clean, object, strings } from './model.ts';

export function draft(value: unknown): PlanDraft | null {
  const row = object(value);
  const questions = strings(row.questions, 8, 300);
  const sourceTypes = strings(row.sourceTypes, 6, 100);
  const counterQuery = clean(row.counterQuery, 300) || undefined;
  const searches = strings(row.searches, 8, 200);
  return questions.length && sourceTypes.length ? { questions, sourceTypes, ...(counterQuery ? { counterQuery } : {}),
    ...(searches.length === questions.length ? { searches } : {}) } : null;
}

/** Apply models the person named in words; anything outside their list is ignored. */
function pickModels(job: Job, value: unknown, available: { id: string; name: string }[]) {
  const asked = object(value);
  const find = (raw: unknown) => {
    const key = clean(raw, 200).toLowerCase();
    return key ? available.find(m => m.id.toLowerCase() === key || m.name.toLowerCase() === key) : undefined;
  };
  const main = find(asked.main), reader = find(asked.reader);
  if (!main && !reader) return;
  const { run } = job;
  run.models = { ...run.models!, ...(main ? { main: main.id } : {}), ...(reader ? { reader: reader.id } : {}) };
  const name = (id: string) => available.find(m => m.id === id)?.name ?? id;
  run.models.asked = [...new Set([run.models.main, run.models.reader ?? run.models.main].map(name))].join(' + ');
}

export async function plan(job: Job) {
  const { run } = job;
  job.phase('plan', 'planning');
  const available = choosable(job.deps, job.owner);
  const answer = await job.ask('plan', 'Plan this research. Apply the requested edit if present. Return {"questions":["' + (run.mode === 'deep' ? '5-8' : '2-5') + ' short, plain sub-questions in the question language"],"searches":["one short keyword web search query (3-8 words) per question, same order; use English for technical or international topics"],"counterQuery":"one short keyword web search query looking for contradictory evidence, limitations, or exceptions","sourceTypes":["preferred source types ordered by relevance"]}. Prefer primary, official or peer reviewed sources. Include academic studies when useful. Only if the question or the edit explicitly asks for particular models to do the research, also return "models":{"main":"id","reader":"id"} with ids from availableModels (main plans and writes, reader reads pages; one model for everything means both). Otherwise omit "models".',
    { question: run.question, previous: run.plans.at(-1), edit: run.instruction, availableModels: available });
  const next = draft(answer);
  if (!next) throw new Error('Invalid plan');
  run.plans.push({ ...next, version: run.plans.length + 1, createdAt: Date.now() });
  pickModels(job, answer.models, available);
  delete run.instruction;
}

function normalize(s: string) { return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }
function digest(text: string) { return createHash('sha256').update(normalize(text)).digest('hex'); }

function link(raw: string) {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || raw.length > 2048) return '';
    url.hash = '';
    for (const k of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(k)) url.searchParams.delete(k);
    return url.href;
  } catch { return ''; }
}

function prioritize(hit: ScholarHit, preferences: string) {
  const host = URL.parse(hit.url)?.hostname ?? '';
  if (/forum|experience|deneyim/i.test(preferences) && /forum|reddit|stackexchange/.test(host)) return 5;
  if (/(^|\.)(gov|edu|ac|int|mil|docs|developer)\./.test(host) || /\.(gov|edu|int)$/.test(host)) return 4;
  if (hit.doi && !hit.isPreprint) return 3;
  return /forum|reddit/.test(host) ? 0 : 1;
}

function excerpt(page: PageContent, query: string) {
  // Keep page boundaries so a PDF passage always points at one physical page.
  const words = new Set(normalize(query).split(' ').filter(w => w.length > 3));
  const pieces = (page.pages?.length ? page.pages : [page.text]).flatMap((text, i) => {
    const out = [];
    for (let start = 0; start < text.length; start += 1800) {
      const value = text.slice(start, start + 2000);
      const terms = new Set(normalize(value).split(' '));
      const score = [...words].filter(w => terms.has(w)).length;
      out.push({ value, page: page.pages?.length ? i + 1 : undefined, score });
    }
    return out;
  });
  return pieces.sort((a, b) => b.score - a.score).slice(0, 4);
}

async function read(job: Job, task: ResearchTask, hit: ScholarHit, url: string) {
  const { run } = job;
  const cfg = job.guard();
  run.counters.pages++;
  job.event('read', url, task.id);
  let page: PageContent;
  let abstractOnly = false;
  try {
    const web = job.deps.web ?? await import('./web/index.ts');
    job.guard();
    page = await job.wait(web.readPage(url, { signal: job.signal, ...(cfg.fallbackApiKey ? { fallbackApiKey: cfg.fallbackApiKey } : {}) }));
  } catch {
    job.guard();
    if (!hit.abstract) { job.event('warning', 'page_unavailable', task.id); return; }
    abstractOnly = true;
    page = { url, finalUrl: hit.url, title: hit.title, text: hit.abstract, truncated: false, contentType: 'text/plain' };
  }
  job.guard();
  // OpenAlex landing pages often contain only metadata and an abstract.
  if (task.provider === 'scholar' && !hit.openAccessUrl && !page.pages?.length && hit.abstract) {
    page = { ...page, text: hit.abstract };
    abstractOnly = true;
  }
  const finalUrl = link(page.finalUrl);
  const hash = digest(page.text);
  if (!finalUrl || !page.text.trim() || run.sources.some(s => s.digest === hash || s.url === finalUrl || (hit.doi && s.doi === hit.doi))) return;
  const parts = excerpt(page, task.query);
  const source: ResearchSource = {
    id: 's' + (run.sources.length + 1), url: finalUrl, title: clean(page.title || hit.title, 300),
    publishedAt: clean(page.publishedAt || hit.publishedAt || hit.year?.toString(), 80) || undefined, accessedAt: Date.now(),
    summary: '', digest: hash, primary: false, abstractOnly, truncated: page.truncated || parts.reduce((n, p) => n + p.value.length, 0) < page.text.length,
    doi: clean(hit.doi, 200) || undefined, isPreprint: hit.isPreprint, venue: clean(hit.venue, 200) || undefined
  };
  const result = await job.ask('read', 'Extract relevant evidence, including contradictions. Return {"summary":"short summary","primary":false,"evidence":[{"claim":"one claim","passage":"exact contiguous verbatim substring, 12 to 500 characters","stance":"supports or contradicts"}]}. Never invent a quote. Empty evidence if irrelevant.',
    { question: run.followUp ?? run.question, query: task.query, counter: task.counter, title: source.title, abstractOnly, parts: parts.map(p => p.value) });
  // A competing reader can finish the same syndicated story while this model is working.
  if (run.sources.some(s => s.digest === hash || s.url === finalUrl || (hit.doi && s.doi === hit.doi))) return;
  source.id = 's' + (run.sources.length + 1);
  run.sources.push(source);
  source.summary = clean(result.summary, 600);
  source.primary = result.primary === true;
  for (const item of Array.isArray(result.evidence) ? result.evidence.slice(0, 4) : []) {
    const row = object(item);
    const passage = clean(row.passage, 500), claim = clean(row.claim, 300);
    const part = parts.find(p => p.value.includes(passage));
    if (!part || passage.length < 12 || !claim || !['supports', 'contradicts'].includes(String(row.stance))) {
      job.event('warning', 'invalid_passage', task.id);
      continue;
    }
    // A syndicated paragraph cannot corroborate itself on a different host.
    if (run.evidence.some(e => normalize(e.passage) === normalize(passage))) continue;
    const id = 'e' + (run.evidence.length + 1);
    run.evidence.push({ id, sourceId: source.id, taskId: task.id, claim, passage, page: part.page,
      stance: row.stance === 'contradicts' ? 'contradicts' : 'supports' });
    task.evidenceIds.push(id);
    job.event('evidence', id, task.id);
  }
}

/** The model's own hosted search finds the pages; they are still read and quoted here. */
async function modelSearch(job: Job, query: string): Promise<ScholarHit[]> {
  const answer = await job.ask('search', 'Search the web with your web search tool for the query. Return {"results":[{"url":"page address exactly as the search returned it","title":"page title"}]} with up to 6 pages from different sites. List only pages the search returned.',
    { question: job.run.followUp ?? job.run.question, query });
  return (Array.isArray(answer.results) ? answer.results.slice(0, 6) : []).map(object)
    .map(row => ({ url: clean(row.url, 2000), title: clean(row.title, 300), snippet: '' })).filter(hit => hit.url);
}

async function research(job: Job, task: ResearchTask, seen: Set<string>) {
  const { run } = job;
  const cfg = job.guard();
  if (run.counters.searches >= run.limits.searches || run.counters.pages >= run.limits.pages) return;
  task.status = 'running';
  task.attempts++;
  run.counters.searches++;
  job.event('search', task.query, task.id);
  const opts = { maxResults: 6, signal: job.signal };
  const web = job.deps.web ?? await import('./web/index.ts');
  job.guard();
  let hits: ScholarHit[] = [];
  if (task.provider === 'scholar') hits = await job.wait(web.searchScholar(task.query, opts));
  else if (cfg.searchProvider !== 'model')
    hits = await job.wait(web.searchWeb(task.query, { ...opts, apiKey: cfg.apiKey, provider: cfg.searchProvider }));
  else {
    try { hits = await modelSearch(job, task.query); }
    catch (err) {
      if (job.signal.aborted || err instanceof BudgetExceeded || !cfg.fallbackApiKey) throw err;
    }
    if (!hits.length && cfg.fallbackApiKey)
      hits = await job.wait(web.searchWeb(task.query, { ...opts, apiKey: cfg.fallbackApiKey, provider: 'tinyfish' }));
  }
  const preferences = run.plans.at(-1)!.sourceTypes.join(' ');
  // Video and social feeds carry no readable text worth quoting.
  const unreadable = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com|instagram\.com|facebook\.com|pinterest\.com)$/;
  let count = 0;
  for (const hit of hits.sort((a, b) => prioritize(b, preferences) - prioritize(a, preferences))) {
    job.guard();
    if (run.counters.pages >= run.limits.pages || count >= 3 || (count && job.hurry())) break;
    const url = link(hit.openAccessUrl || hit.url);
    if (!url || seen.has(url) || unreadable.test(URL.parse(url)?.hostname ?? '')) continue;
    seen.add(url);
    count++;
    await read(job, task, hit, url);
  }
  task.status = 'done';
}

function tasksFor(run: ResearchRun, web: boolean) {
  const plan = run.plans.at(-1)!;
  const asked = run.gap ? [{ query: run.gap, question: run.gap }]
    : plan.questions.map((question, i) => ({ query: plan.searches?.[i] || question, question }));
  const academic = /academ|akadem|paper|journal|peer|hakem|makale|bilim|scholar|stud(y|ies)|araştırma/i.test(plan.sourceTypes.join(' '));
  function add({ query, question }: { query: string; question?: string }, counter: boolean, scholar = false) {
    run.tasks.push({ id: 't' + (run.tasks.length + 1), query, question, counter, provider: scholar || !web ? 'scholar' : 'web',
      status: 'pending', attempts: 0, evidenceIds: [] });
  }
  add(asked[0], false, academic);
  if (run.gap) {
    if (web && academic) add(asked[0], false, false);
    if (!academic) add(asked[0], false, true);
    return;
  }
  // Without a dedicated counter query the last question doubles as the counter-check.
  if (plan.counterQuery) add({ query: plan.counterQuery }, true);
  else if (asked.length > 1) add(asked.at(-1)!, true);
  else add(asked[0], true);
  for (const item of plan.counterQuery ? asked.slice(1) : asked.slice(1, -1)) add(item, false);
  if (web && academic) add(asked[0], false, false);
  if (!academic) add(asked[0], false, true);
}

async function followUps(job: Job) {
  const { run } = job;
  const answer = await job.ask('review', 'What is still missing, unverified or contested? Return {"queries":["up to 4 new short keyword search queries"]}. Return an empty list if the evidence already answers the question well.',
    { question: run.question, searched: run.tasks.map(t => t.query).slice(-24), findings: run.evidence.slice(-40).map(e => e.claim) });
  const done = new Set(run.tasks.map(t => normalize(t.query)));
  const queries = strings(answer.queries, 4, 300).filter(q => !done.has(normalize(q)));
  const web = run.tasks.some(t => t.provider === 'web');
  for (const query of queries) {
    run.tasks.push({ id: 't' + (run.tasks.length + 1), query, counter: false, provider: web ? 'web' : 'scholar',
      status: 'pending', attempts: 0, evidenceIds: [] });
  }
  job.save();
  return queries.length > 0;
}

export async function collect(job: Job, pool: ResearchPool) {
  const { run } = job;
  job.phase('search', 'researching');
  const { apiKey, searchProvider } = job.guard();
  if (run.tasks.length === run.taskOffset) {
    const searchable = searchProvider === 'model' || Boolean(apiKey);
    if (!searchable) job.event('warning', searchProvider + '_not_configured');
    tasksFor(run, searchable);
  }
  const seen = new Set(run.sources.map(s => s.url));
  for (;;) {
    job.guard();
    if (job.hurry()) return job.limit('time');
    if (run.emptyRounds >= 2) return job.limit('no_new_evidence');
    if (run.counters.pages >= run.limits.pages) return job.limit('pages');
    if (run.counters.searches >= run.limits.searches) return job.limit('searches');
    if (job.remaining() < 1024) return job.limit('tokens');
    const batch = run.tasks.slice(run.taskOffset).filter(t => t.status === 'pending' || t.status === 'running').slice(0, 2);
    if (!batch.length) {
      // Deep mode keeps digging: ask what is still missing until a limit or an empty answer ends it.
      if (run.mode !== 'deep' || run.gap !== undefined || !(await followUps(job))) return;
      continue;
    }
    const before = run.evidence.length;
    const results = await Promise.allSettled(batch.map(t => pool.use(job.signal, async () => {
      try { await research(job, t, seen); }
      catch (err) {
        if (job.signal.aborted || err instanceof BudgetExceeded) throw err;
        t.status = 'failed';
        job.event('warning', 'task_failed', t.id);
      }
    })));
    job.guard();
    if (results.some(r => r.status === 'rejected')) return job.limit('tokens');
    run.emptyRounds = before === run.evidence.length ? run.emptyRounds + 1 : 0;
    job.save();
  }
}
