/** Deep Research v1. Times are Unix ms, durations in ms. All ids are scoped to the signed-in owner. */
export const RESEARCH_SEARCH_PROVIDERS = Object.freeze(['tinyfish', 'tavily', 'model'] as const);
export type ResearchSearchProvider = typeof RESEARCH_SEARCH_PROVIDERS[number];
export type ResearchMode = 'standard' | 'deep';
export interface ResearchLimits {
  targetMs: number; timeMs: number; searches: number; pages: number; tokens: number; daily: number;
}
export const RESEARCH_LIMITS: Record<ResearchMode, ResearchLimits> = {
  standard: { targetMs: 300_000, timeMs: 1_200_000, searches: 12, pages: 24, tokens: 400_000, daily: 5 },
  deep: { targetMs: 1_200_000, timeMs: 2_400_000, searches: 48, pages: 100, tokens: 1_500_000, daily: 5 }
};
/** access.roles.<role>.research. Numeric overrides only lower the mode ceilings, except daily. */
export interface ResearchPolicy {
  model?: string; readerModel?: string; daily?: number; timeMs?: number;
  searches?: number; pages?: number; tokens?: number; allowDeep?: boolean;
}

/** `searches[i]` is the short web query for `questions[i]`; `questions` is what the person reads. */
export interface PlanDraft { questions: string[]; searches?: string[]; sourceTypes: string[]; counterQuery?: string }
export interface ResearchPlan extends PlanDraft { version: number; createdAt: number }
export type ResearchStatus = 'planning' | 'awaiting_start' | 'reviewing' | 'researching' | 'writing' |
  'checking' | 'correcting' | 'completed' | 'stopped' | 'interrupted' | 'failed';
export interface ResearchCounters { searches: number; pages: number; tokens: number; elapsedMs: number }
export type ResearchLimit = 'time' | 'searches' | 'pages' | 'tokens' | 'no_new_evidence';
export interface ResearchProgress {
  seq: number; at: number; status: ResearchStatus; counters: ResearchCounters;
  step: 'status' | 'search' | 'read' | 'evidence' | 'warning' | 'limit';
  detail?: string; taskId?: string;
}
export interface ResearchTask {
  id: string; query: string; question?: string; provider: 'web' | 'scholar'; counter: boolean;
  status: 'pending' | 'running' | 'done' | 'failed'; attempts: number; evidenceIds: string[];
}
export interface ResearchSource {
  id: string; url: string; title: string; publishedAt?: string; accessedAt: number;
  summary: string; digest: string; primary: boolean; abstractOnly: boolean; truncated: boolean;
  doi?: string; isPreprint?: boolean; venue?: string;
}
export interface ResearchEvidence {
  id: string; sourceId: string; taskId: string; claim: string; passage: string;
  page?: number; stance: 'supports' | 'contradicts';
}
export type ResearchBadge = 'primary' | 'independent' | 'single_source' | 'abstract_only' | 'conflicting' | 'inference';
export interface ResearchClaim { text: string; citations: number[]; badges: ResearchBadge[]; section?: string }
export interface ResearchReport {
  version: number; planVersion: number; question: string; createdAt: number;
  /** Plain text. [n] resolves via citations[n - 1] -> evidence.id -> sourceId. */
  text: string; citations: string[]; claims: ResearchClaim[]; issues: string[]; notFound: boolean;
  usedSourceIds: string[]; unusedSourceIds: string[];
  /** Paragraphs dropped because their sources did not carry them; `unverified` = the audit did not finish. */
  omitted?: number; unverified?: boolean;
  counters: ResearchCounters; limit?: ResearchLimit; queries: string[];
}
export interface ResearchSummary {
  id: string; chatId: string; question: string; mode: ResearchMode; status: ResearchStatus;
  updatedAt: number;
}
export interface ResearchRun extends ResearchSummary {
  createdAt: number; limits: ResearchLimits; counters: ResearchCounters; limit?: ResearchLimit;
  plans: ResearchPlan[]; tasks: ResearchTask[]; sources: ResearchSource[]; evidence: ResearchEvidence[];
  reports: ResearchReport[]; events: ResearchProgress[]; error?: string;
  /** Pending work survives restarts. Follow-ups get a new budget and retain all earlier evidence. */
  followUp?: string; gap?: string; taskOffset: number; emptyRounds: number; correctionAttempted?: boolean;
  phase: 'plan' | 'review' | 'search' | 'write'; instruction?: string;
  /** Pinned when the question is sent; `asked` names the models the person requested in words. */
  models?: { main: string; reader?: string; asked?: string };
}
export interface ResearchReply { run: ResearchRun; chat?: { id: string; title: string } }
export interface ResearchCreate { chatId?: string; question: string; mode?: ResearchMode }
export type ResearchEdit = { version: number } & ({ plan: PlanDraft } | { instruction: string });
export interface ResearchTriage { simple: boolean }
export interface ResearchList { runs: ResearchSummary[] }

/** All require FEATURE.DEEP_RESEARCH. Errors are { error: string }, 404 also hides foreign ids.
 * GET events streams SSE data frames after seq=from (default 0), closing at rest. Refetch the run then.
 * POST create/edit can return planning. Only start approves a plan. Resume preserves remaining budget.
 * write finishes a stopped/interrupted search from existing evidence without another search.
 * Quota counts starts and follow-ups per UTC day. Plan creation has its own equal daily allowance.
 */
type Route<M, P, B, R> = { method: M; path: P; body: B; response: R };
export interface ResearchRoutes {
  triage: Route<'POST', '/api/research/triage', { question: string }, ResearchTriage>;
  create: Route<'POST', '/api/research', ResearchCreate, ResearchReply>;
  list: Route<'GET', '/api/research?chatId=:chatId', never, ResearchList>;
  get: Route<'GET', '/api/research/:id', never, ResearchReply>;
  events: Route<'GET', '/api/research/:id/events?from=:seq', never, ResearchProgress>;
  edit: Route<'PATCH', '/api/research/:id/plan', ResearchEdit, ResearchReply>;
  start: Route<'POST', '/api/research/:id/start', { version: number }, ResearchReply>;
  stop: Route<'POST', '/api/research/:id/stop', {}, ResearchReply>;
  resume: Route<'POST', '/api/research/:id/resume', {}, ResearchReply>;
  write: Route<'POST', '/api/research/:id/write', {}, ResearchReply>;
  followUp: Route<'POST', '/api/research/:id/follow-up', { question: string }, ResearchReply>;
}
