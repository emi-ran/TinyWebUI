import { randomUUID } from 'node:crypto';
import type { ResearchCreate, ResearchEdit, ResearchProgress, ResearchRun, ResearchStatus } from '../../shared/research.ts';
import { ALL_USERS } from '../store/index.ts';
import { HttpError } from '../http.ts';
import { logger } from '../log.ts';
import { collect, plan } from './collect.ts';
import { BudgetExceeded, Job, ResearchPool } from './job.ts';
import { restrict, settings, type ResearchDeps, type Owner } from './model.ts';
import { review, writeReport } from './report.ts';

const log = logger('research');
const MAX_PLAN_REVISIONS = 8;
const counters = () => ({ searches: 0, pages: 0, tokens: 0, elapsedMs: 0 });
type Subscriber = (event?: ResearchProgress) => void;
interface Active { job: Job; subscribers: Set<Subscriber>; done: Promise<void> }

async function execute(job: Job, pool: ResearchPool): Promise<ResearchStatus> {
  const { run } = job;
  if (run.phase === 'plan') {
    await plan(job);
    return 'awaiting_start';
  }
  if (run.phase !== 'write') {
    try {
      if (run.phase === 'review') await review(job);
      if (run.gap !== '') await collect(job, pool);
    } catch (error) {
      job.controller.signal.throwIfAborted();
      if (!(error instanceof BudgetExceeded) && !job.signal.aborted) throw error;
      job.limit(job.signal.aborted || error.message === 'time' ? 'time' : 'tokens');
    }
  }
  job.controller.signal.throwIfAborted();
  const report = await writeReport(job);
  job.controller.signal.throwIfAborted();
  run.reports.push(report);
  delete run.followUp;
  delete run.gap;
  return 'completed';
}

export function createResearch(deps: ResearchDeps) {
  const { store } = deps;
  const active = new Map<string, Active>();
  const pool = new ResearchPool();
  let closing = false;
  store.research.interruptAll(ALL_USERS);

  function get(id: string, owner: Owner): ResearchRun {
    const run = store.research.get(id, owner);
    if (!run || !store.chats.get(run.chatId, owner)) throw new HttpError(404, 'research_not_found');
    return run;
  }

  function launch(run: ResearchRun, owner: Owner, charge?: 'plan' | 'start') {
    if (closing) throw new HttpError(503, 'server_closing');
    const { limits } = settings(deps, owner, run.mode, run.models);
    restrict(run.limits, limits);
    delete run.error;
    run.updatedAt = Date.now();
    run.status = ({ plan: 'planning', review: 'reviewing', search: 'researching', write: 'writing' } as const)[run.phase];
    const denied = store.research.begin(run, owner, charge);
    if (denied) throw new HttpError(denied === 'busy' ? 409 : 429, 'research_' + denied);
    const subscribers = new Set<Subscriber>();
    const job = new Job(deps, run, owner, ev => { for (const send of subscribers) send(ev); });
    const done = (async () => {
      let status: ResearchStatus = 'failed';
      try {
        status = await execute(job, pool);
      } catch (error) {
        if (job.controller.signal.aborted) status = job.closing ? 'interrupted' : 'stopped';
        else {
          run.error = error instanceof BudgetExceeded ? 'budget_exhausted' : 'research_failed';
          if (error instanceof BudgetExceeded) job.limit(error.message === 'time' ? 'time' : 'tokens');
        }
      } finally {
        try {
          job.finish(status);
          if (status === 'completed' && store.chats.get(run.chatId, owner)) store.chats.touch(run.chatId);
        } finally {
          active.delete(run.id);
          for (const send of subscribers) send();
        }
      }
    })().catch(() => log.warn('Research checkpoint unavailable (chat removed or storage error)'));
    active.set(run.id, { job, done, subscribers });
    return run;
  }

  /** The model showing in the person's composer right now. */
  const selected = (owner: Owner) => deps.modelFor(owner, owner ? store.users.get(owner)?.role ?? null : null);

  function create(owner: Owner, { chatId = '', question, mode = 'standard' }: ResearchCreate) {
    const { limits } = settings(deps, owner, mode);
    let created: { id: string; title: string } | undefined;
    let targetChatId = chatId;
    if (!targetChatId) {
      const row = store.chats.create({ title: question.slice(0, 60) }, owner)!;
      targetChatId = row.id;
      created = { id: row.id, title: row.title };
    } else if (!store.chats.get(targetChatId, owner)) {
      throw new HttpError(404, 'chat_not_found');
    }
    const now = Date.now();
    try {
      const run = launch({ id: randomUUID(), chatId: targetChatId, question, mode, limits,
        status: 'planning', phase: 'plan', models: { main: selected(owner) }, createdAt: now, updatedAt: now, counters: counters(), plans: [],
        tasks: [], sources: [], evidence: [], reports: [], events: [], emptyRounds: 0, taskOffset: 0 }, owner, 'plan');
      if (!created) store.chats.touch(targetChatId);
      return created ? { run, chat: created } : { run };
    } catch (err) {
      if (created) store.chats.delete(created.id, owner);
      throw err;
    }
  }

  function approvedPlan(id: string, owner: Owner, version: number) {
    const run = get(id, owner);
    if (run.status !== 'awaiting_start' || !run.plans.length || version !== run.plans.length)
      throw new HttpError(409, 'plan_changed_or_started');
    return run;
  }

  function edit(id: string, owner: Owner, update: ResearchEdit) {
    const run = approvedPlan(id, owner, update.version);
    if ('instruction' in update) {
      if (run.plans.length >= MAX_PLAN_REVISIONS) throw new HttpError(429, 'plan_revision_limit');
      run.instruction = update.instruction;
      return launch(run, owner);
    }
    run.updatedAt = Date.now();
    run.plans.push({ ...update.plan, version: update.version + 1, createdAt: run.updatedAt });
    store.research.save(run, owner, false);
    return run;
  }

  function start(id: string, owner: Owner, version: number) {
    const run = approvedPlan(id, owner, version);
    run.phase = 'search';
    return launch(run, owner, 'start');
  }

  function followUp(id: string, owner: Owner, question: string) {
    const run = get(id, owner);
    if (run.status !== 'completed') throw new HttpError(409, 'report_not_ready');
    run.phase = 'review';
    run.followUp = question;
    run.taskOffset = run.tasks.length;
    run.emptyRounds = 0;
    run.counters = counters();
    run.models = { main: selected(owner) };
    run.limits = settings(deps, owner, run.mode, run.models).limits;
    delete run.correctionAttempted;
    delete run.limit;
    return launch(run, owner, 'start');
  }

  function resume(id: string, owner: Owner, writeOnly: boolean) {
    const run = get(id, owner);
    if (!['interrupted', 'stopped', 'failed'].includes(run.status) || (writeOnly && run.phase === 'plan'))
      throw new HttpError(409, 'cannot_resume');
    if (writeOnly) run.phase = 'write';
    return launch(run, owner);
  }

  async function stop(id: string, owner: Owner) {
    get(id, owner);
    const item = active.get(id);
    if (!item) throw new HttpError(409, 'research_not_running');
    item.job.controller.abort();
    await item.done;
    return get(id, owner);
  }

  function subscribe(id: string, owner: Owner, from: number, send: Subscriber) {
    const run = get(id, owner);
    for (const ev of run.events.slice(from)) send(ev);
    const item = active.get(id);
    if (!item) { send(); return; }
    item.subscribers.add(send);
    return () => item.subscribers.delete(send);
  }

  async function abortForChat(chatId: string) {
    const matching = [...active.values()].filter(item => item.job.run.chatId === chatId);
    for (const { job } of matching) job.controller.abort();
    await Promise.all(matching.map(item => item.done));
  }

  async function close() {
    closing = true;
    for (const { job } of active.values()) { job.closing = true; job.controller.abort(); }
    await Promise.all([...active.values()].map(item => item.done));
  }

  return { get, create, edit, start, stop, resume, followUp, subscribe, abortForChat, close,
    list(chatId: string, owner: Owner) {
      if (!store.chats.get(chatId, owner)) throw new HttpError(404, 'chat_not_found');
      return store.research.list(chatId, owner);
    }
  };
}
export type Research = ReturnType<typeof createResearch>;
