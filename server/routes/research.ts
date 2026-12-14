import { FEATURE } from '../../shared/features.ts';
import type { ResearchList, ResearchReply, ResearchRun, ResearchTriage } from '../../shared/research.ts';
import type { SignedIn } from '../access/auth_gate.ts';
import { PING_MS } from '../chat/runs.ts';
import { HttpError, json, readJson } from '../http.ts';
import { draft } from '../research/collect.ts';
import { ownerOf } from '../store/scope.ts';
import type { Route, RouteContext, RouteDeps } from './types.ts';

const feature = FEATURE.DEEP_RESEARCH;
function field(value: unknown, max = 2000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new HttpError(400, 'invalid_research_input');
  return value.trim();
}
function version(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new HttpError(400, 'invalid_plan_version');
  return value;
}
type Context = RouteContext<SignedIn>;
const reply = (ctx: Context, run: ResearchRun, status = 200) => json(ctx.res, status, { run } satisfies ResearchReply);

export function researchRoutes({ research }: Pick<RouteDeps, 'research'>): Route[] {
  return [
    { method: 'POST', path: /^\/api\/research\/triage$/, feature, handle: async ({ req, res }) => {
      const question = field((await readJson(req)).question);
      // Local and advisory. Choosing quick answer uses the normal chat endpoint.
      const simple = question.length < 120 && question.split(/\s+/).length <= 14
        && !/analiz|araştır|karşılaştır|kaynak|kanıt|rapor|compare|research|evidence|report|analy[sz]|neden|why|[?].+[?]/i.test(question);
      json(res, 200, { simple } satisfies ResearchTriage);
    } },
    { method: 'POST', path: /^\/api\/research$/, feature, handle: async ctx => {
      const body = await readJson(ctx.req);
      const mode = body.mode ?? 'standard';
      if (mode !== 'standard' && mode !== 'deep') throw new HttpError(400, 'invalid_mode');
      let chatId = '';
      if (body.chatId !== undefined && body.chatId !== null) {
        if (typeof body.chatId !== 'string' || body.chatId.length > 200) throw new HttpError(400, 'invalid_research_input');
        chatId = body.chatId.trim();
      }
      const created = research.create(ownerOf(ctx.auth.userId), { chatId, question: field(body.question), mode });
      json(ctx.res, 202, created satisfies ResearchReply);
    } },
    { method: 'GET', path: /^\/api\/research$/, feature, handle: ({ res, url, auth }) => {
      const runs = research.list(field(url.searchParams.get('chatId'), 200), ownerOf(auth.userId));
      json(res, 200, { runs } satisfies ResearchList);
    } },
    { method: 'GET', path: /^\/api\/research\/([\w-]+)$/, feature, handle: ctx =>
      reply(ctx, research.get(ctx.params[0], ownerOf(ctx.auth.userId))) },
    { method: 'PATCH', path: /^\/api\/research\/([\w-]+)\/plan$/, feature, handle: async ctx => {
      const body = await readJson(ctx.req);
      const v = version(body.version);
      const owner = ownerOf(ctx.auth.userId);
      if (body.instruction !== undefined && body.plan === undefined)
        return reply(ctx, research.edit(ctx.params[0], owner, { version: v, instruction: field(body.instruction) }), 202);
      const plan = draft(body.plan);
      if (!plan || body.instruction !== undefined) throw new HttpError(400, 'invalid_plan');
      reply(ctx, research.edit(ctx.params[0], owner, { version: v, plan }));
    } },
    { method: 'POST', path: /^\/api\/research\/([\w-]+)\/start$/, feature, handle: async ctx => {
      const body = await readJson(ctx.req);
      reply(ctx, research.start(ctx.params[0], ownerOf(ctx.auth.userId), version(body.version)), 202);
    } },
    { method: 'POST', path: /^\/api\/research\/([\w-]+)\/stop$/, feature, handle: async ctx =>
      reply(ctx, await research.stop(ctx.params[0], ownerOf(ctx.auth.userId))) },
    { method: 'POST', path: /^\/api\/research\/([\w-]+)\/(resume|write)$/, feature, handle: ctx =>
      reply(ctx, research.resume(ctx.params[0], ownerOf(ctx.auth.userId), ctx.params[1] === 'write'), 202) },
    { method: 'POST', path: /^\/api\/research\/([\w-]+)\/follow-up$/, feature, handle: async ctx => {
      const body = await readJson(ctx.req);
      reply(ctx, research.followUp(ctx.params[0], ownerOf(ctx.auth.userId), field(body.question)), 202);
    } },
    { method: 'GET', path: /^\/api\/research\/([\w-]+)\/events$/, feature, handle: ({ res, auth, params, url }) => {
      const from = Number(url.searchParams.get('from') ?? 0);
      if (!Number.isSafeInteger(from) || from < 0) throw new HttpError(400, 'invalid_cursor');
      const owner = ownerOf(auth.userId);
      research.get(params[0], owner);
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
      const ping = setInterval(() => res.write(': ping\n\n'), PING_MS).unref();
      const detach = research.subscribe(params[0], owner, from, event => {
        if (!event) res.end();
        else if (!res.destroyed) res.write('data: ' + JSON.stringify(event) + '\n\n');
      });
      res.on('close', () => { clearInterval(ping); detach?.(); });
    } }
  ];
}
