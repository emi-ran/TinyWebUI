import { json, readJson } from '../http.ts';
import { FEATURE } from '../../shared/features.ts';
import type { MemoryReply } from '../../shared/api.ts';
import { ProfileBudgetError, type MemoryKind } from '../store/memory.ts';
import type { Route, RouteDeps } from './types.ts';

export function memoryRoutes({ store }: Pick<RouteDeps, 'store'>): Route[] {
  return [
    { method: 'GET', path: /^\/api\/memories$/, feature: FEATURE.MEMORY, handle: ({ res, auth }) =>
      json(res, 200, { memories: store.memories.listWithProjects(auth.userId) }) },
    { method: 'PATCH', path: /^\/api\/memories\/([\w.-]+)$/, feature: FEATURE.MEMORY, handle: async ({ req, res, auth, params: [id] }) => {
      if (!store.memories.get(id, auth.userId)) return json(res, 404, { error: 'no such memory' });
      const body = await readJson(req);
      const patch: { content?: string; kind?: MemoryKind } = {};
      if (body.content !== undefined) {
        if (typeof body.content !== 'string' || !body.content.trim() || body.content.trim().length > 4000) return json(res, 400, { error: 'content must be 1–4000 characters' });
        patch.content = body.content.trim();
      }
      if (body.kind !== undefined) {
        if (body.kind !== 'profile' && body.kind !== 'episodic') return json(res, 400, { error: 'invalid memory kind' });
        patch.kind = body.kind;
      }
      try {
        if (!store.memories.update(id, patch, auth.userId)) return json(res, 404, { error: 'no such memory' });
        const memory = store.memories.getWithProject(id, auth.userId);
        if (!memory) return json(res, 404, { error: 'no such memory' });
        return json(res, 200, { memory } satisfies MemoryReply);
      }
      catch (err) {
        if (err instanceof ProfileBudgetError) return json(res, 400, { error: err.message });
        throw err;
      }
    } },
    { method: 'DELETE', path: /^\/api\/memories\/([\w.-]+)$/, feature: FEATURE.MEMORY, handle: ({ res, auth, params: [id] }) => {
      const deleted = store.memories.delete(id, auth.userId);
      return deleted ? json(res, 200, { deleted: 1 }) : json(res, 404, { error: 'no such memory' });
    } },
    { method: 'DELETE', path: /^\/api\/memories$/, feature: FEATURE.MEMORY, handle: ({ res, auth }) =>
      json(res, 200, { deleted: store.memories.deleteAll(auth.userId) }) }
  ];
}
