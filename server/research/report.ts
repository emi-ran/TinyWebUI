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

const unsafe = /(?:[a-z][\w+.-]*:\/\/|\bwww\.[\p{L}\d-]+|\b[\p{L}\d-]+\.(?:com|org|edu|gov|io|co|mil|int|info|biz|tr|uk|de|fr|jp|cn|au|ca)\b|\b[\p{L}\d-]+\.[a-z]{2,}\/\S|\[[^\]]*\]\s*\([^)]*\)|\[\s*\d+\s*\]|<\/?[a-z][\w:-]*(?:\s[^>]*)?>)/iu;
const plain = (value: unknown) => {
  const text = clean(value, 800);
  return unsafe.test(text) ? '' : text;
};

const MONTHS: Record<string, string> = {
  january: 'm:01', jan: 'm:01', ocak: 'm:01', oca: 'm:01',
  february: 'm:02', feb: 'm:02', şubat: 'm:02', şub: 'm:02',
  march: 'm:03', mar: 'm:03', mart: 'm:03',
  april: 'm:04', apr: 'm:04', nisan: 'm:04', nis: 'm:04',
  may: 'm:05', mayıs: 'm:05',
  june: 'm:06', jun: 'm:06', haziran: 'm:06', haz: 'm:06',
  july: 'm:07', jul: 'm:07', temmuz: 'm:07', tem: 'm:07',
  august: 'm:08', aug: 'm:08', ağustos: 'm:08', ağu: 'm:08',
  september: 'm:09', sep: 'm:09', sept: 'm:09', eylül: 'm:09', eyl: 'm:09',
  october: 'm:10', oct: 'm:10', ekim: 'm:10', eki: 'm:10',
  november: 'm:11', nov: 'm:11', kasım: 'm:11', kas: 'm:11',
  december: 'm:12', dec: 'm:12', aralık: 'm:12', ara: 'm:12'
};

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
  // Canonicalize month names across English and Turkish.
  for (const m of lower.matchAll(/\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec|ocak|oca|şubat|şub|mart|nisan|nis|mayıs|haziran|haz|temmuz|tem|ağustos|ağu|eylül|eyl|ekim|eki|kasım|kas|aralık|ara)\b/gu)) {
    const code = MONTHS[m[1]];
    if (code) out.push(code);
  }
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
  index: number; text: string; ids: string[]; entries: ResearchEvidence[]; inference: boolean; mismatches: string[];
}

function validate(run: ResearchRun, raw: unknown, evidence: ResearchEvidence[], allowPendingFacts = false) {
  const claims: ResearchClaim[] = [], citations: string[] = [], issues: string[] = [], pending: PendingFactClaim[] = [];
  const rows = object(raw).claims;
  for (const [i, value] of (Array.isArray(rows) ? rows.slice(0, 24) : []).entries()) {
    const row = object(value), text = plain(row.text);
    const ids = [...new Set(strings(row.evidenceIds, 8, 40))];
    const entries = evidence.filter(e => ids.includes(e.id));
    if (!text || !entries.length || entries.length !== ids.length || !Array.isArray(row.evidenceIds)
      || row.evidenceIds.some(id => !ids.includes(id))) {
      issues.push('Claim ' + (i + 1) + ' omitted: invalid text or citation.');
      continue;
    }
    const supported = new Set(entries.flatMap(e => facts(e.passage, true)));
    const mismatches = [...new Set(facts(text).filter(x => !supported.has(x)))];
    if (mismatches.length) {
      if (allowPendingFacts) {
        pending.push({ index: i + 1, text, ids, entries, inference: row.inference === true, mismatches });
      } else {
        issues.push('Claim ' + (i + 1) + ' omitted: number, unit or date mismatch.');
      }
      continue;
    }
    const refs = ids.map(id => {
      if (!citations.includes(id)) citations.push(id);
      return citations.indexOf(id) + 1;
    });
    claims.push({ text, citations: refs, badges: badges(run, entries, row.inference === true) });
  }
  if (!claims.length && !pending.length) issues.push('No verifiable claims.');
  return { claims, citations, issues, pending };
}

const writePrompt = 'Write a coherent report as ordered short plain-text paragraphs. Cite only supplied evidence IDs. Every factual claim must be directly supported by verbatim passages. Preserve numbers, units, dates, uncertainty, conflicts, preprint and abstract limitations. Mark inferences. Return {"claims":[{"text":"paragraph without links or brackets","evidenceIds":["e1"],"inference":false}]}. Return empty claims if insufficient.';

export async function writeReport(job: Job): Promise<ResearchReport> {
  const { run } = job;
  job.phase('write', 'writing');
  const question = run.followUp || run.question;
  const queries = run.tasks.slice(run.taskOffset).filter(t => t.attempts).map(t => t.query);
  const evidence = context(run, Math.min(run.mode === 'deep' ? 60_000 : 24_000, Math.floor(job.remaining() * 0.19)));
  const input = { original: run.question, question, evidence };
  let checked = validate(run, null, evidence);
  let unresolved: string[] = [];
  if (evidence.length) {
    try {
      const draft = await job.ask('write', writePrompt, input, Math.floor(job.remaining() * 0.45));
      checked = validate(run, draft, evidence, true);
      const draftForCheck = [
        ...checked.claims.map((c, idx) => ({ index: idx + 1, text: c.text, evidenceIds: c.citations.map(n => checked.citations[n - 1]), inference: c.badges.includes('inference') })),
        ...checked.pending.map(p => ({ index: p.index, text: p.text, evidenceIds: p.ids, inference: p.inference, factMismatches: p.mismatches }))
      ];
      job.phase('write', 'checking');
      const audit = await job.ask('check', 'Independently audit the draft against original passages. Check actual support, completeness, copied sources, uncertainty, dates and contradictions. For any item with factMismatches, include its index in supportedFactClaims ONLY if every mismatched number, unit, or date is genuinely supported by its cited passages. Return {"issues":["specific unresolved issue per claim"],"supportedFactClaims":[1]}.',
        { ...input, draft: draftForCheck, problems: checked.issues });
      if (!Array.isArray(audit.issues)) throw new Error('Invalid audit');
      const approvedFacts = new Set(Array.isArray(audit.supportedFactClaims)
        ? audit.supportedFactClaims.filter((n): n is number => typeof n === 'number' && Number.isSafeInteger(n))
        : []);
      for (const p of checked.pending) {
        if (approvedFacts.has(p.index)) {
          const refs = p.ids.map(id => {
            if (!checked.citations.includes(id)) checked.citations.push(id);
            return checked.citations.indexOf(id) + 1;
          });
          checked.claims.push({ text: p.text, citations: refs, badges: badges(run, p.entries, true) });
          checked.issues.push('Claim ' + p.index + ': number/date phrasing verified by checker (not verbatim).');
        } else {
          checked.issues.push('Claim ' + p.index + ' omitted: number, unit or date mismatch.');
        }
      }
      checked.pending = [];
      if (!checked.claims.length && !checked.issues.includes('No verifiable claims.')) checked.issues.push('No verifiable claims.');
      unresolved = audit.issues.slice(0, 8).map(x => plain(x) || 'Unclear reviewer concern.');
      if ((checked.issues.length || unresolved.length) && !run.correctionAttempted) {
        run.correctionAttempted = true;
        job.phase('write', 'correcting');
        const currentDraft = checked.claims.map(c => ({ text: c.text, evidenceIds: c.citations.map(n => checked.citations[n - 1]), inference: c.badges.includes('inference') }));
        const fixed = await job.ask('correct', writePrompt + ' Correct this draft once using the review. Omit unsupported claims.',
          { ...input, draft: currentDraft, problems: [...checked.issues, ...unresolved] });
        const fixedChecked = validate(run, fixed, evidence, false);
        if (fixedChecked.claims.length || !checked.claims.length) {
          checked = fixedChecked;
          // There is no second independent opinion. Retain the review for the reader.
          unresolved = unresolved.map(issue => 'Review before revision (not rechecked): ' + issue);
        } else {
          unresolved = ['Revision produced no verifiable claims; kept previous draft.', ...unresolved];
        }
      }
    } catch (error) {
      job.controller.signal.throwIfAborted();
      for (const p of checked.pending) checked.issues.push('Claim ' + p.index + ' omitted: number, unit or date mismatch.');
      checked.pending = [];
      if (error instanceof BudgetExceeded || job.signal.aborted) {
        job.limit(job.signal.aborted ? 'time' : 'tokens');
        unresolved.push('Writing or verification incomplete.');
      } else if (!checked.claims.length) {
        throw error;
      } else {
        unresolved.push('Verification incomplete.');
      }
    }
  } else if (run.evidence.length) job.limit('tokens');
  const { claims, citations } = checked;
  const used = new Set(evidence.filter(e => citations.includes(e.id)).map(e => e.sourceId));
  const issues = [...checked.issues, ...unresolved];
  const text = claims.length
    ? claims.map(c => c.text + ' ' + c.citations.map(n => '[' + n + ']').join('')).join('\n\n')
    : 'Doğrulanabilir bir yanıt bulamadım. ' + (queries.length ? 'Aranan konular: ' + queries.join(' · ') : 'Mevcut kanıtlar yetersiz kaldı.');
  return { version: run.reports.length + 1, planVersion: run.plans.length, question, createdAt: Date.now(),
    text, claims, citations, issues, notFound: !claims.length, queries, limit: run.limit, counters: { ...run.counters },
    usedSourceIds: [...used], unusedSourceIds: run.sources.filter(s => !used.has(s.id)).map(s => s.id) };
}
