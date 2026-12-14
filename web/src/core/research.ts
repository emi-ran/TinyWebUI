/**
 * Pure helpers for Deep Research: safe URL handling, formatting, labels,
 * citation preprocessing for Markdown, and plain-Markdown report export.
 */
import { locale, t } from '../i18n/i18n.ts';
import type {
  ResearchBadge,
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

/**
 * Turns inline `[n]` citation markers in a report into `[n](rcite:n)` links so
 * the app's existing Markdown renderer turns them into accessible buttons without
 * touching fenced code blocks, inline code spans, or existing markdown links.
 */
export function prepareReportMarkdown(text: string, citationCount: number): string {
  if (!text || citationCount <= 0) return text;
  const lines = text.split('\n');
  let inFence = false;
  let fenceChar = '';
  const out = lines.map((line) => {
    const fence = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) { inFence = true; fenceChar = ch; }
      else if (ch === fenceChar) { inFence = false; fenceChar = ''; }
      return line;
    }
    if (inFence) return line;
    return replaceCitationsInLine(line, citationCount);
  });
  return out.join('\n');
}

function replaceCitationsInLine(line: string, citationCount: number): string {
  // Split around inline code spans so `[1]` inside backticks stays literal.
  const parts = line.split(/(`+[^`]*`+)/g);
  return parts.map((part, idx) => {
    if (idx % 2 === 1) return part;
    // Match `[n]` not preceded by `]` or `\` and not followed by `(` or `[` (which would be a markdown link).
    return part.replace(/(?<![\\\]])\[(\d+)\](?![(\[])/g, (full, rawNum: string) => {
      const n = Number(rawNum);
      if (!Number.isInteger(n) || n < 1 || n > citationCount) return full;
      return `[${n}](rcite:${n})`;
    });
  }).join('');
}

/** Builds a clean Markdown copy of a research report including sources and stats. */
export function reportToMarkdown(report: ResearchReport, sources: ResearchSource[]): string {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const lines: string[] = [report.text.trim()];
  const used = report.usedSourceIds.map((id) => byId.get(id)).filter((s): s is ResearchSource => Boolean(s));
  const unused = report.unusedSourceIds.map((id) => byId.get(id)).filter((s): s is ResearchSource => Boolean(s));

  if (used.length) {
    lines.push('', '## Sources');
    used.forEach((s, i) => {
      const safe = safeHttpUrl(s.url);
      const label = s.title || hostOf(s.url) || s.url;
      const meta = [s.venue || hostOf(s.url), s.publishedAt].filter(Boolean).join(' · ');
      lines.push(`${i + 1}. ${safe ? `[${label}](${safe})` : label}${meta ? ` — ${meta}` : ''}`);
    });
  }
  if (unused.length) {
    lines.push('', '## Read but not used');
    unused.forEach((s) => {
      const safe = safeHttpUrl(s.url);
      const label = s.title || hostOf(s.url) || s.url;
      lines.push(`- ${safe ? `[${label}](${safe})` : label}`);
    });
  }
  lines.push(
    '',
    '---',
    `Duration: ${formatDuration(report.counters.elapsedMs)} · Searches: ${report.counters.searches} · Pages read: ${report.counters.pages}`
  );
  return lines.join('\n');
}
