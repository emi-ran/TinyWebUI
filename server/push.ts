import { lookup } from 'node:dns/promises';
import { Agent } from 'node:https';
import ipaddr from 'ipaddr.js';
import * as webpush from 'web-push';
import { logger } from './log.ts';
import { fcmConfigured, sendFcm } from './fcm.ts';
import type { Store } from './store/index.ts';
import type { ConfigSource } from './config/config.ts';
import type { ChatRow } from './store/chats.ts';
import type { PushPayload } from '../shared/api.ts';

const log = logger('push');
function publicAddress(address: string): boolean {
  try { return ipaddr.process(address).range() === 'unicast'; } catch { return false; }
}
export async function validateEndpoint(endpoint: unknown): Promise<boolean> {
  if (typeof endpoint !== 'string' || endpoint.length > 2048) return false;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const addresses = ipaddr.isValid(host) ? [{ address: host }] : await lookup(host, { all: true });
    return addresses.length > 0 && addresses.every(({ address }) => publicAddress(address));
  } catch { return false; }
}
export function validKey(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value) && value.length <= 256 && Buffer.from(value, 'base64url').length === bytes;
}
export function answerPreview(answer: string): string {
  return answer.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '').replace(/[`*_~#>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
}
export async function sendPush(store: Store, source: ConfigSource, chat: ChatRow, answer: string, ok: boolean): Promise<void> {
  const subscriptions = store.push.list(chat.user_id);
  const android = fcmConfigured ? store.androidPush.list(chat.user_id) : [];
  const androidDelivery = Promise.all(android.map(async (device) => {
    const result = await sendFcm(device.token, chat.id, ok);
    if (result === 'unregistered') store.androidPush.remove(chat.user_id, device.token);
    else if (result === 'failed') log.warn('Android push delivery failed');
  }));
  if (!subscriptions.length) { await androidDelivery; return; }
  const keys = source.vapidKeys(() => webpush.generateVAPIDKeys());
  const payload: PushPayload = { title: chat.title?.trim() || 'Peyk', body: ok ? answerPreview(answer) : 'The answer failed.', chatId: chat.id };
  await Promise.all(subscriptions.map(async (sub) => {
    try {
      if (!await validateEndpoint(sub.endpoint)) throw new Error('invalid endpoint');
      // Resolve again during the actual connection and reject every non-public address.
      const agent = new Agent({ autoSelectFamily: false, lookup: (hostname, options, callback) => {
        void lookup(hostname, { all: true }).then((addresses) => {
          if (!addresses.length || addresses.some(({ address }) => !publicAddress(address))) return callback(new Error('invalid address'), '', 0);
          const selected = addresses.find((a) => !options.family || options.family === a.family) || addresses[0];
          callback(null, selected.address, selected.family);
        }).catch(() => callback(new Error('DNS lookup failed'), '', 0));
      } });
      try {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, JSON.stringify(payload), {
          vapidDetails: { subject: 'mailto:push@example.com', ...keys }, agent, timeout: 10000
        });
      } finally { agent.destroy(); }
    } catch (err) {
      if (typeof err === 'object' && err && 'statusCode' in err && (err.statusCode === 404 || err.statusCode === 410)) store.push.remove(chat.user_id, sub.endpoint);
      else log.warn('push delivery failed');
    }
  }));
  await androidDelivery;
}

