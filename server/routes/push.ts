import * as webpush from 'web-push';
import { isSignedIn } from '../access/auth_gate.ts';
import { hashToken, sessionToken } from '../access/auth.ts';
import { json, readJson } from '../http.ts';
import { validKey, validateEndpoint } from '../push.ts';
import type { Route, RouteDeps } from './types.ts';
import type { PushPublicKeyReply } from '../../shared/api.ts';

export function pushRoutes({ store, source, config }: Pick<RouteDeps, 'store' | 'source' | 'config'>): Route[] {
  return [
    { method: 'GET', path: /^\/api\/push$/, feature: null, handle: ({ res, auth }) => {
      if (!isSignedIn(auth)) return json(res, 401, { error: 'unauthorized' });
      return json(res, 200, { publicKey: source.vapidKeys(() => webpush.generateVAPIDKeys()).publicKey } satisfies PushPublicKeyReply);
    } },
    { method: 'POST', path: /^\/api\/push\/subscriptions$/, feature: null, handle: async ({ req, res, auth }) => {
      if (!isSignedIn(auth)) return json(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      const keys = body.keys && typeof body.keys === 'object' && !Array.isArray(body.keys) ? body.keys as Record<string, unknown> : {};
      if (typeof body.endpoint !== 'string' || !await validateEndpoint(body.endpoint) || !validKey(keys.p256dh, 65) || !validKey(keys.auth, 16)) return json(res, 400, { error: 'invalid subscription' });
      if (!store.push.upsert(auth.userId, body.endpoint, keys.p256dh, keys.auth)) return json(res, 400, { error: 'subscription limit reached' });
      return json(res, 200, { ok: true });
    } },
    { method: 'POST', path: /^\/api\/push\/android$/, feature: null, handle: async ({ req, res, auth }) => {
      if (!isSignedIn(auth)) return json(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      if (typeof body.token !== 'string' || !body.token.trim() || body.token.length > 4096 || /\s/.test(body.token)) return json(res, 400, { error: 'invalid token' });
      const cfg = config();
      const session = cfg.authMode === 'multiuser' ? sessionToken(req, cfg) : null;
      if (cfg.authMode === 'multiuser' && !session) return json(res, 401, { error: 'unauthorized' });
      if (!store.androidPush.upsert(auth.userId, body.token, session ? hashToken(session) : null)) return json(res, 400, { error: 'subscription limit reached' });
      return json(res, 200, { ok: true });
    } },
    { method: 'DELETE', path: /^\/api\/push\/android$/, feature: null, handle: async ({ req, res, auth }) => {
      if (!isSignedIn(auth)) return json(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      if (typeof body.token !== 'string' || !body.token.trim() || body.token.length > 4096 || /\s/.test(body.token)) return json(res, 400, { error: 'invalid token' });
      store.androidPush.remove(auth.userId, body.token);
      return json(res, 200, { ok: true });
    } },
    { method: 'DELETE', path: /^\/api\/push\/subscriptions$/, feature: null, handle: async ({ req, res, auth }) => {
      if (!isSignedIn(auth)) return json(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      if (typeof body.endpoint !== 'string' || body.endpoint.length > 2048) return json(res, 400, { error: 'invalid endpoint' });
      store.push.remove(auth.userId, body.endpoint);
      return json(res, 200, { ok: true });
    } }
  ];
}

