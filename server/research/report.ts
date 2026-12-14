import type { ResearchBadge, ResearchClaim, ResearchEvidence, ResearchReport, ResearchRun } from '../../shared/research.ts';
import { BudgetExceeded, type Job } from './job.ts';
import { clean, object, strings } from './model.ts';

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);

/** Rank the entire ledger, then pack whole passages, never partial quotes. */
function context(run: ResearchRun, bytes: number) {
  const terms = words(run.followUp || run.question);
  const ranked = run.evidence.map(e => {
    const tokens = words(e.claim + ' ' + e.passage);
    const source = run.sources.find(s => s.id === e.sourceId)!;
    const relevance = [...terms].filter(w => tokens.has(w)).length;
    const score = relevance * 5 + Number(source.primary) + Number(e.stance === 'contradicts') + Number(!source.abstractOnly);
    return { score, entry: { ...e, title: source.title, date: source.publishedAt, abstractOnly: source.abstractOnly, preprint: source.isPreprint } };
  }).sort((a, b) => b.score - a.score);
  const result = [];
  for (const { entry } of ranked) {
    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (size > bytes) continue;
    result.push(entry);
    bytes -= size;
  }
  return result;
}

export async function review(job: Job) {
  const { run } = job;
  job.phase('review', 'reviewing');
  if (run.gap !== undefined) return;
  if (!run.evidence.length) { run.gap = run.followUp; return; }
  const result = await job.ask('review', 'Can the follow-up be answered entirely from these passages? Return {"sufficient":true,"gap":""} or {"sufficient":false,"gap":"one focused search query only for the missing fact"}.',
    { original: run.question, question: run.followUp, evidence: context(run, Math.min(24_000, job.remaining() / 2)) });
  run.gap = result.sufficient === true ? '' : clean(result.gap, 300) || run.followUp;
  job.save();
}

/** Web content may not smuggle links or markup into a report; stray citation markers are just dropped. */
const unsafe = /(?:[a-z][\w+.-]*:\/\/|\bwww\.[\p{L}\d-]+|\]\s*\(|<\/?(?:script|img|a|iframe|style)\b[^>]*>)/iu;
const plain = (value: unknown, max = 2000) => {
  const text = clean(value, max).replace(/\s*\[\s*(?:e?\d+\s*,?\s*)+\]/g, '');
  return unsafe.test(text) ? '' : text;
};

/** Full names only for Turkish: its abbreviations are ordinary words ("ara", "kas", "eki"). */
const MONTHS: Record<string, string> = Object.fromEntries([
  'january jan ocak', 'february feb şubat', 'march mar mart', 'april apr nisan', 'may mayıs', 'june jun haziran',
  'july jul temmuz', 'august aug ağustos', 'september sept sep eylül', 'october oct ekim', 'november nov kasım', 'december dec aralık'
].flatMap((names, i) => names.split(' ').map(name => [name, 'm:' + String(i + 1).padStart(2, '0')])));
const MONTH_NAMES = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
/** A month counts only next to a number: "May 2026", "12 Mayıs" — never the verb "may". */
const MONTH_PATTERN = new RegExp(`(?<=\\d(?:st|nd|rd|th|\\.)?\\s{1,2})(?:${MONTH_NAMES})(?!\\p{L})|(?<!\\p{L})(?:${MONTH_NAMES})(?=[\\s,]{1,3}\\d)`, 'gu');

const UNIT_ALIASES: Record<string, string> = {
  $: 'usd', usd: 'usd', '€': 'eur', eur: 'eur', '£': 'gbp', gbp: 'gbp',
  '₺': 'try', try: 'try', tl: 'try', '%': '%', percent: '%', yüzde: '%',
  million: 'million', milyon: 'million', mn: 'million',
  billion: 'billion', milyar: 'billion', bn: 'billion',
  thousand: 'thousand', bin: 'thousand'
};

function normalizeNum(raw: string): string {
  let n = raw;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(n)) n = n.replace(/,/g, '');
  else if (/^\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(n)) n = n.replace(/\./g, '').replace(',', '.');
  else n = n.replace(',', '.');
  if (n.includes('.')) n = n.replace(/\.?0+$/, '');
  return n;
}

function facts(text: string, expandSupport = false): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  // Canonicalize ISO and numeric dates (YYYY-MM-DD, YYYY-MM, DD/MM/YYYY, DD.MM.YYYY).
  for (const m of lower.matchAll(/\b(\d{4})[-/](\d{1,2})(?:[-/](\d{1,2}))?\b/g)) {
    const [, y, mo, d] = m;
    const moNum = Number(mo);
    if (moNum >= 1 && moNum <= 12) {
      out.push(y, 'm:' + String(moNum).padStart(2, '0'));
      if (d && Number(d) >= 1 && Number(d) <= 31) out.push(String(Number(d)));
    }
  }
  for (const m of lower.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g)) {
    const [, d, mo, y] = m;
    const moNum = Number(mo);
    if (moNum >= 1 && moNum <= 12) {
      out.push(y, 'm:' + String(moNum).padStart(2, '0'));
      if (Number(d) >= 1 && Number(d) <= 31) out.push(String(Number(d)));
    }
  }
  for (const m of lower.matchAll(MONTH_PATTERN)) out.push(MONTHS[m[0]]);
  // Canonicalize numbers with optional currency/percent prefix and unit suffix (skipping already-split date strings).
  const strippedDates = lower.replace(/\b\d{4}[-/]\d{1,2}(?:[-/]\d{1,2})?\b|\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b/g, ' ');
  for (const m of strippedDates.matchAll(/(?:([%$€£₺]|yüzde)\s*)?(\d+(?:[.,]\d+)*)(?:\s*(%|‰|°[cf]|(?:kg|mg|g|km|cm|mm|m|ml|l|kw|kwh|mw|gb|mb|hz|usd|eur|gbp|try|tl|million|billion|thousand|milyon|milyar|bin|mn|bn|percent)(?!\p{L})))?/gu)) {
    const prefix = m[1] ? (UNIT_ALIASES[m[1]] ?? m[1]) : '';
    const num = normalizeNum(m[2]);
    const suffix = m[3] ? (UNIT_ALIASES[m[3]] ?? m[3]) : '';
    const unit = prefix && suffix && prefix !== suffix ? prefix + suffix : (suffix || prefix);
    if (unit) {
      out.push(num + unit);
      if (expandSupport) out.push(num);
    } else {
      out.push(num);
    }
  }
  return out;
}

function badges(run: ResearchRun, entries: ResearchEvidence[], inference: boolean): ResearchBadge[] {
  const sources = run.sources.filter(s => entries.some(e => e.sourceId === s.id));
  const tags: ResearchBadge[] = [];
  const hosts = new Set(sources.map(s => new URL(s.url).hostname.replace(/^www\./, '')));
  if (sources.some(s => s.primary)) tags.push('primary');
  if (sources.some(s => s.abstractOnly)) tags.push('abstract_only');
  if (hosts.size === 1) tags.push('single_source');
  if (entries.some(e => e.stance === 'contradicts')) tags.push('conflicting');
  else if (hosts.size > 1 && !inference) tags.push('independent');
  if (inference) tags.push('inference');
  return tags;
}

interface PendingFactClaim {
  claim: ResearchClaim; ids: string[];
}
interface Row { section: string; text: string; ids: string[]; inference: boolean }

/** The model answers in sections; a flat claim list is accepted too. */
function rows(run: ResearchRun, raw: unknown, evidence: ResearchEvidence[]) {
  const data = object(raw);
  const sections = Array.isArray(data.sections) ? data.sections : [{ heading: '', paragraphs: data.claims }];
  const out: Row[] = [];
  let invalid = 0;
  for (const value of sections.slice(0, 12)) {
    const section = object(value);
    const heading = plain(section.heading, 120);
    for (const item of Array.isArray(section.paragraphs) ? section.paragraphs.slice(0, 12) : []) {
      const row = object(item), text = plain(row.text);
      // Unknown ids are ignored; a paragraph with no real source is dropped.
      const ids = [...new Set(strings(row.evidenceIds, 12, 40))].filter(id => evidence.some(e => e.id === id));
      if (text && ids.length) out.push({ section: heading, text, ids, inference: row.inference === true });
      else invalid++;
    }
  }
  return { rows: out.slice(0, 60), invalid };
}

/** Split paragraphs whose numbers and dates stand in their sources from those an auditor must confirm. */
function validate(run: ResearchRun, raw: unknown, evidence: ResearchEvidence[]) {
  const parsed = rows(run, raw, evidence);
  const pending: PendingFactClaim[] = [];
  const items = parsed.rows.map(row => {
    const entries = evidence.filter(e => row.ids.includes(e.id));
    const sources = run.sources.filter(s => entries.some(e => e.sourceId === s.id));
    const supported = new Set([
      ...entries.flatMap(e => facts(e.passage, true)),
      ...sources.flatMap(s => facts(s.title + ' ' + (s.publishedAt ?? ''), true)),
      ...facts(run.question + ' ' + (run.followUp ?? ''), true)
    ]);
    const mismatches = [...new Set(facts(row.text).filter(x => !supported.has(x)))];
    const claim: ResearchClaim = { text: row.text, citations: [], badges: badges(run, entries, row.inference), ...(row.section ? { section: row.section } : {}) };
    const item = { claim, ids: entries.map(e => e.id) };
    if (mismatches.length) pending.push(item);
    return { ...item, mismatches };
  });
  return { items, pending, invalid: parsed.invalid };
}

const writePrompt = 'Write a thorough, well organised research report from the evidence, not a short summary. Open with a section that has an empty heading and answers the question directly in 1-2 paragraphs. Then 3-7 sections with short headings, each with 2-5 paragraphs of 3-6 sentences: concrete names, figures, comparisons, disagreements between sources, limitations and what remains unknown. Use as much of the relevant evidence as you can, without repeating yourself. Length: LENGTH words. Each paragraph cites the evidence IDs that support it; cite only supplied IDs and keep numbers, units and dates exactly as the passages give them. Set inference true for your own conclusions. Return {"sections":[{"heading":"","paragraphs":[{"text":"plain text without links, brackets or markdown","evidenceIds":["e1"],"inference":false}]}]}. Return empty sections if the evidence is insufficient.';

export async function writeReport(job: Job): Promise<ResearchReport> {
  const { run } = job;
  job.phase('write', 'writing');
  const question = run.followUp || run.question;
  const deep = run.mode === 'deep';
  const queries = run.tasks.slice(run.taskOffset).filter(t => t.attempts).map(t => t.query);
  const evidence = context(run, Math.min(deep ? 140_000 : 60_000, Math.floor(job.remaining() * 0.6)));
  const input = { original: run.question, question, evidence };
  const claims: ResearchClaim[] = [], citations: string[] = [];
  let omitted = 0, unverified = false;
  if (evidence.length) {
    const draft = await job.ask('write', writePrompt.replace('LENGTH', deep ? '1500-3000' : '700-1400'), input, Math.floor(job.remaining() * 0.6));
    const checked = validate(run, draft, evidence);
    omitted = checked.invalid;
    let keep = checked.items.filter(item => !item.mismatches.length);
    if (checked.items.length) {
      try {
        job.phase('write', 'checking');
        const audit = await job.ask('check', 'Independently audit every draft paragraph against the passages it cites. List an index in "unsupported" only if the paragraph states something its passages do not carry or contradict; wording, translation and clearly marked inferences are fine. For an item with factMismatches, list its index in "supportedFactClaims" if every listed number, unit or date is nevertheless correct according to its passages. Return {"unsupported":[],"supportedFactClaims":[]}.',
          { ...input, draft: checked.items.map((item, i) => ({ index: i + 1, text: item.claim.text, evidenceIds: item.ids, ...(item.mismatches.length ? { factMismatches: item.mismatches } : {}) })) });
        if (!Array.isArray(audit.unsupported)) throw new Error('Invalid audit');
        const numbers = (value: unknown) => new Set(Array.isArray(value) ? value.map(Number) : []);
        const bad = numbers(audit.unsupported), confirmed = numbers(audit.supportedFactClaims);
        keep = checked.items.filter((item, i) => !bad.has(i + 1) && (!item.mismatches.length || confirmed.has(i + 1)));
      } catch (error) {
        job.controller.signal.throwIfAborted();
        if (error instanceof BudgetExceeded || job.signal.aborted) job.limit(job.signal.aborted ? 'time' : 'tokens');
        unverified = true;
      }
    }
    omitted += checked.items.length - keep.length;
    for (const { claim, ids } of keep) {
      claim.citations = ids.map(id => {
        if (!citations.includes(id)) citations.push(id);
        return citations.indexOf(id) + 1;
      });
      claims.push(claim);
    }
  } else if (run.evidence.length) job.limit('tokens');
  const used = new Set(citations.map(id => run.evidence.find(e => e.id === id)!.sourceId));
  const text = claims.length
    ? claims.map((c, i) => (c.section && c.section !== claims[i - 1]?.section ? '## ' + c.section + '\n\n' : '')
      + c.text + ' ' + c.citations.map(n => '[' + n + ']').join('')).join('\n\n')
    : 'Doğrulanabilir bir yanıt bulamadım. ' + (queries.length ? 'Aranan konular: ' + queries.join(' · ') : 'Mevcut kanıtlar yetersiz kaldı.');
  return { version: run.reports.length + 1, planVersion: run.plans.length, question, createdAt: Date.now(),
    text, claims, citations, issues: [], omitted, unverified, notFound: !claims.length, queries, limit: run.limit, counters: { ...run.counters },
    usedSourceIds: [...used], unusedSourceIds: run.sources.filter(s => !used.has(s.id)).map(s => s.id) };
}
