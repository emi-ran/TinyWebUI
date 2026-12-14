/**
 * Pure helpers for Deep Research: safe URL handling, formatting, labels,
 * citation numbering, and plain-Markdown report export.
 */
import { locale, t } from '../i18n/i18n.ts';
import type {
  ResearchBadge,
  ResearchEvidence,
  ResearchLimit,
  ResearchReport,
  ResearchRun,
  ResearchSource,
  ResearchStatus
} from '../../../shared/research.ts';

export const ACTIVE_STATUSES: ReadonlySet<ResearchStatus> = new Set<ResearchStatus>([
  'planning',
  'reviewing',
  'researching',
  'writing',
  'checking',
  'correcting'
]);

export function isActiveStatus(status: ResearchStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

export const STATUS_LABEL: Record<ResearchStatus, string> = {
  planning: t('Drafting plan'),
  awaiting_start: t('Plan ready'),
  reviewing: t('Reviewing evidence'),
  researching: t('Researching'),
  writing: t('Writing report'),
  checking: t('Checking citations'),
  correcting: t('Refining report'),
  completed: t('Completed'),
  stopped: t('Stopped'),
  interrupted: t('Interrupted'),
  failed: t('Failed')
};

export const LIMIT_LABEL: Record<ResearchLimit, string> = {
  time: t('Time limit reached'),
  searches: t('Search limit reached'),
  pages: t('Page limit reached'),
  tokens: t('Token budget reached'),
  no_new_evidence: t('Stopped after no new evidence was found')
};

export const BADGE_LABEL: Record<ResearchBadge, string> = {
  primary: t('Primary source'),
  independent: t('Independently confirmed'),
  single_source: t('Single source'),
  abstract_only: t('Abstract only'),
  conflicting: t('Conflicting'),
  inference: t('Inference')
};

export type ProviderWarningCode = 'tinyfish_not_configured' | 'tavily_not_configured';

const PROVIDER_WARNING_TEXT: Record<ProviderWarningCode, string> = {
  tinyfish_not_configured: t('TinyFish search is not configured. Ask an administrator to add a TinyFish API key or switch search provider.'),
  tavily_not_configured: t('Tavily search is not configured. Ask an administrator to add a Tavily API key or switch search provider.')
};

export function formatProgressDetail(detail: string | undefined): string {
  if (!detail) return '';
  if (detail === 'tinyfish_not_configured' || detail === 'tavily_not_configured') {
    return PROVIDER_WARNING_TEXT[detail];
  }
  return detail;
}

export function providerWarningFor(run: ResearchRun): { code: ProviderWarningCode; message: string } | null {
  for (let i = run.events.length - 1; i >= 0; i--) {
    const ev = run.events[i];
    if (ev.step === 'warning' && (ev.detail === 'tinyfish_not_configured' || ev.detail === 'tavily_not_configured')) {
      return { code: ev.detail, message: PROVIDER_WARNING_TEXT[ev.detail] };
    }
  }
  return null;
}

/** Only http(s) URLs may become clickable links. */
export function safeHttpUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.href;
  } catch {
    return null;
  }
  return null;
}

export function hostOf(raw: string | undefined | null): string {
  const safe = safeHttpUrl(raw);
  if (!safe) return '';
  try {
    return new URL(safe).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins >= 60) {
    const hours = Math.floor(mins / 60);
    const remMins = mins % 60;
    return t('{hours}h {mins}m', { hours, mins: remMins });
  }
  return mins > 0 ? t('{mins}m {secs}s', { mins, secs: String(secs).padStart(2, '0') }) : t('{secs}s', { secs });
}

export function formatMinutes(ms: number): string {
  const mins = Math.round(ms / 60_000);
  return t('{mins} min', { mins });
}

export function formatTime(ts: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export function isPlanRevisionLimitError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (status === 429 || !status) && /plan_revision_limit/i.test(msg);
}

export function isQuotaError(err: unknown): boolean {
  if (isPlanRevisionLimitError(err)) return false;
  const status = (err as { status?: number } | null)?.status;
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return status === 429 || /\b(quota|daily limit|rate limit)\b/i.test(msg);
}

export interface CitedClaim {
  text: string; section: string; inference: boolean;
  refs: { num: number; evidence: ResearchEvidence[] }[];
}

/** Citations are shown per source: [1] is the first source the report leans on. */
export function citedReport(report: ResearchReport, run: ResearchRun): { claims: CitedClaim[]; sources: ResearchSource[] } {
  const sourceById = new Map(run.sources.map((s) => [s.id, s]));
  const evidenceById = new Map(run.evidence.map((e) => [e.id, e]));
  const sources: ResearchSource[] = [];
  const claims = report.claims.map((claim) => {
    const refs = new Map<number, ResearchEvidence[]>();
    for (const n of claim.citations) {
      const evidence = evidenceById.get(report.citations[n - 1]);
      const source = evidence && sourceById.get(evidence.sourceId);
      if (!evidence || !source) continue;
      if (!sources.includes(source)) sources.push(source);
      const num = sources.indexOf(source) + 1;
      refs.set(num, [...(refs.get(num) ?? []), evidence]);
    }
    return {
      text: claim.text,
      section: claim.section ?? '',
      inference: claim.badges.includes('inference'),
      refs: [...refs].map(([num, evidence]) => ({ num, evidence })).sort((a, b) => a.num - b.num)
    };
  });
  return { claims, sources };
}

/** Plain Markdown copy of a research report, numbered the same way as on screen. */
export function reportToMarkdown(report: ResearchReport, run: ResearchRun): string {
  const { claims, sources } = citedReport(report, run);
  const lines: string[] = [`# ${report.question}`];
  if (!claims.length) lines.push('', report.text.trim());
  claims.forEach((claim, i) => {
    if (claim.section && claim.section !== claims[i - 1]?.section) lines.push('', `## ${claim.section}`);
    lines.push('', `${claim.text} ${claim.refs.map((r) => `[${r.num}]`).join('')}`);
  });
  if (sources.length) {
    lines.push('', `## ${t('Sources')}`);
    sources.forEach((s, i) => {
      const safe = safeHttpUrl(s.url);
      const label = s.title || hostOf(s.url) || s.url;
      lines.push(`${i + 1}. ${safe ? `[${label}](${safe})` : label}`);
    });
  }
  return lines.join('\n');
}
