import { readFile } from 'node:fs/promises';
import { createSign } from 'node:crypto';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TIMEOUT_MS = 10_000;
// Only the sender needs the inline key. Local MCP processes inherit process.env.
const inlineAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const accountPath = process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim();
export const fcmConfigured = Boolean(inlineAccount || accountPath);

type Credentials = { client_email: string; private_key: string; project_id: string };
type Access = { token: string; project: string };
let cached: (Access & { expires: number }) | undefined;
let pending: Promise<Access> | undefined;

async function accessToken(): Promise<Access> {
  if (cached && cached.expires > Date.now() + 60_000) return cached;
  if (pending) return pending;
  pending = (async () => {
    const raw = inlineAccount || (accountPath && await readFile(accountPath, 'utf8'));
    if (!raw) throw new Error('missing service account');
    const credentials = JSON.parse(raw) as Partial<Credentials>;
    if (typeof credentials.client_email !== 'string' || !credentials.client_email ||
        typeof credentials.private_key !== 'string' || !credentials.private_key ||
        typeof credentials.project_id !== 'string' || !/^[a-z0-9][a-z0-9-]{4,61}[a-z0-9]$/.test(credentials.project_id)) {
      throw new Error('invalid service account');
    }
    const now = Math.floor(Date.now() / 1000);
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iss: credentials.client_email, scope: SCOPE, aud: TOKEN_URL, iat: now, exp: now + 3600 })}`;
    const assertion = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(credentials.private_key, 'base64url')}`;
    const response = await fetch(TOKEN_URL, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
      signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error'
    });
    if (!response.ok) throw new Error('token request failed');
    const result = await response.json() as { access_token?: unknown; expires_in?: unknown };
    if (typeof result.access_token !== 'string' || !result.access_token || typeof result.expires_in !== 'number' || !Number.isFinite(result.expires_in) || result.expires_in <= 0) throw new Error('invalid token response');
    cached = { token: result.access_token, project: credentials.project_id, expires: Date.now() + result.expires_in * 1000 };
    return cached;
  })();
  try { return await pending; } finally { pending = undefined; }
}

// Only the FCM-specific UNREGISTERED code proves that the registration can be removed.
export async function sendFcm(token: string, chatId: string, ok: boolean): Promise<'sent' | 'unregistered' | 'failed'> {
  if (!fcmConfigured) return 'failed';
  try {
    const access = await accessToken();
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(access.project)}/messages:send`, {
      method: 'POST', headers: { authorization: `Bearer ${access.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ message: { token, notification: { title: 'Peyk', body: ok ? 'Yanıtın hazır.' : 'Yanıt oluşturulamadı.' }, data: { chatId }, android: { notification: { channel_id: 'peyk_answers', tag: chatId } } } }),
      signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'error'
    });
    if (response.ok) return 'sent';
    const result = await response.json() as { error?: { details?: unknown } };
    if (Array.isArray(result.error?.details) && result.error.details.some((detail: unknown) =>
      typeof detail === 'object' && detail !== null && '@type' in detail && detail['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' && 'errorCode' in detail && detail.errorCode === 'UNREGISTERED')) return 'unregistered';
  } catch { /* Credentials and provider responses must not enter logs. */ }
  return 'failed';
}
