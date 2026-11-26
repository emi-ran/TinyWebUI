import { createHash, createHmac } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';

export interface R2Config { endpoint: string; bucket: string; accessKeyId: string; secretAccessKey: string }
export class R2Error extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) { super(message); this.status = status; }
}

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const hmac = (key: string | Buffer, value: string) => createHmac('sha256', key).update(value).digest();
const encode = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** SigV4 takes an encoded path and signs the supplied lower-case headers. */
export function signV4(method: string, url: URL, payloadHash: string, credentials: Pick<R2Config, 'accessKeyId' | 'secretAccessKey'>, date: Date, region: string, service: string, extra: Record<string, string> = {}): Record<string, string> {
  const stamp = date.toISOString().replace(/[:-]|\.\d{3}/g, ''), day = stamp.slice(0, 8);
  const scope = `${day}/${region}/${service}/aws4_request`;
  const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
  const query = [...url.searchParams].map(([k, v]) => [encode(k), encode(v)]).sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1])).map(pair => pair.join('=')).join('&');
  const headers: Record<string, string> = { ...extra, host: url.host, 'x-amz-date': stamp };
  const names = Object.keys(headers).sort(), signed = names.join(';');
  const canonicalHeaders = names.map(name => `${name}:${headers[name].trim().replace(/\s+/g, ' ')}\n`).join('');
  const canonical = `${method}\n${url.pathname}\n${query}\n${canonicalHeaders}\n${signed}\n${payloadHash}`;
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = createHmac('sha256', key).update(`AWS4-HMAC-SHA256\n${stamp}\n${scope}\n${hash(canonical)}`).digest('hex');
  return { ...extra, 'x-amz-date': stamp,
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` };
}

export function signRequest(method: string, url: URL, payloadHash: string, credentials: Pick<R2Config, 'accessKeyId' | 'secretAccessKey'>, date: Date): Record<string, string> {
  return signV4(method, url, payloadHash, credentials, date, 'auto', 's3', { 'x-amz-content-sha256': payloadHash });
}

export function r2Location(config: R2Config): string {
  let endpoint: URL;
  try { endpoint = new URL(config.endpoint); } catch { throw new R2Error('Invalid R2 endpoint'); }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.search || endpoint.hash || endpoint.username || endpoint.password || !config.bucket || config.bucket.includes('/')) throw new R2Error('Invalid R2 endpoint or bucket');
  return `${endpoint.href.replace(/\/$/, '')}/${encode(config.bucket)}`;
}

/** Deletes an object. A 404 means it is already gone, which is the outcome the caller wants. */
export async function r2Delete(config: R2Config, key: string): Promise<void> {
  try { await r2Request(config, 'DELETE', key); }
  catch (err) { if (!(err instanceof R2Error && err.status === 404)) throw err; }
}

export async function r2Request(config: R2Config, method: 'PUT' | 'GET' | 'DELETE', key: string, file?: { path: string; size: number; hash: string }, signal?: AbortSignal): Promise<Response> {
  const url = new URL(`${r2Location(config)}/${key.split('/').map(encode).join('/')}`);
  const headers = signRequest(method, url, file?.hash ?? hash(''), config, new Date());
  if (file) headers['content-length'] = String(file.size);
  const timeout = AbortSignal.timeout(30000);
  const options: RequestInit & { duplex?: 'half' } = { method, headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' };
  if (file) { options.body = Readable.toWeb(createReadStream(file.path)) as ReadableStream; options.duplex = 'half'; }
  let response: Response;
  try { response = await fetch(url, options); } catch { throw new R2Error('R2 host is unreachable or timed out'); }
  if (!response.ok) {
    const body = (await response.text()).slice(0, 4096);
    if (/RequestTimeTooSkewed|RequestExpired/i.test(body)) throw new R2Error('R2 rejected the request because of clock skew', response.status);
    if (response.status === 401 || response.status === 403) throw new R2Error('R2 rejected the credentials or bucket access', response.status);
    if (response.status === 404) throw new R2Error('R2 bucket or object was not found', response.status);
    throw new R2Error(`R2 request failed (HTTP ${response.status})`, response.status);
  }
  return response;
}
