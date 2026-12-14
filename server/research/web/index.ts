import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Parser } from 'htmlparser2';
import ipaddr from 'ipaddr.js';
import type { ResearchSearchProvider } from '../../../shared/research.ts';

export interface SearchHit { url: string; title: string; snippet: string; publishedAt?: string }
export type SearchProvider = ResearchSearchProvider;
export interface ScholarHit extends SearchHit { doi?: string; year?: number; venue?: string; authors?: string[]; abstract?: string; openAccessUrl?: string; isPreprint?: boolean }
export interface PageContent { url: string; finalUrl: string; title: string; text: string; publishedAt?: string; contentType: string; pages?: string[]; truncated: boolean }
type ErrorCode = 'blocked_address'|'bad_url'|'too_large'|'unsupported_type'|'timeout'|'http_error'|'no_text'|'provider_error';
export class WebAccessError extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.name = 'WebAccessError'; this.code = code; }
}
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 50;
const TIMEOUT = 30000;

function publicAddress(address: string): boolean {
  try {
    const ip = ipaddr.parse(address);
    if (ip.kind() === 'ipv4') return ip.range() === 'unicast';
    // Permit only global IPv6 unicast. Transition and special-purpose ranges
    // are excluded entirely, including mapped IPv4, NAT64 and 6to4.
    const v6 = ip as ipaddr.IPv6;
    return v6.match(ipaddr.parse('2000::') as ipaddr.IPv6, 3) && v6.range() === 'unicast'
      && !v6.match(ipaddr.parse('2001::') as ipaddr.IPv6, 23)
      && !v6.match(ipaddr.parse('2002::') as ipaddr.IPv6, 16)
      && !v6.match(ipaddr.parse('64:ff9b::') as ipaddr.IPv6, 96);
  } catch { return false; }
}
function parseUrl(value: string): URL {
  let u: URL;
  try { u = new URL(value); } catch { throw new WebAccessError('bad_url', 'Invalid URL'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port) throw new WebAccessError('bad_url', 'Only HTTP(S) URLs without credentials or non-default ports are allowed');
  u.hash = '';
  return u;
}
async function resolve(u: URL, signal: AbortSignal): Promise<{ address: string; family: number }> {
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addresses: { address: string; family: number }[];
  try {
    if (signal.aborted) throw new WebAccessError('timeout', 'Request cancelled or timed out');
    addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await new Promise((done, fail) => {
      const abort = () => fail(new WebAccessError('timeout', 'Request cancelled or timed out'));
      signal.addEventListener('abort', abort, { once: true });
      lookup(host, { all: true, verbatim: true }).then(done, fail).finally(() => signal.removeEventListener('abort', abort));
    });
  } catch (err) {
    if (err instanceof WebAccessError) throw err;
    throw new WebAccessError('http_error', 'DNS lookup failed');
  }
  if (!addresses.length || addresses.some(a => !publicAddress(a.address))) throw new WebAccessError('blocked_address', 'Address is not public');
  return addresses[0];
}
function parseCharset(header: string): string | undefined {
  const match = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(header);
  return (match?.[1] ?? match?.[2] ?? match?.[3])?.trim() || undefined;
}
function sniffHtmlCharset(body: Buffer): string | undefined {
  let found: string | undefined;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (found || name !== 'meta') return;
      if (attrs.charset) found = attrs.charset.trim() || undefined;
      else if (attrs['http-equiv']?.toLowerCase() === 'content-type' && attrs.content) found = parseCharset(attrs.content);
    }
  }, { lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: true });
  parser.write(body.subarray(0, 4096).toString('latin1'));
  parser.end();
  return found;
}
export function decodeBody(body: Buffer, charset?: string, isHtml = false): string {
  const label = charset || (isHtml ? sniffHtmlCharset(body) : undefined) || 'utf-8';
  try { return new TextDecoder(label).decode(body); }
  catch { return new TextDecoder('utf-8').decode(body); }
}
export function readEncodedStream(
  response: NodeJS.ReadableStream & { destroy(): unknown; pipe<T extends NodeJS.WritableStream>(dest: T): T },
  rawEncoding: string | undefined,
  signal: AbortSignal,
  onAbort?: () => void
): Promise<Buffer> {
  const encoding = (rawEncoding || 'identity').trim().toLowerCase();
  const zlibOpts = { maxOutputLength: MAX_BYTES + 1 };
  const decoder = (encoding === 'gzip' || encoding === 'x-gzip') ? createGunzip(zlibOpts)
    : (encoding === 'deflate' || encoding === 'x-deflate') ? createInflate(zlibOpts)
    : encoding === 'br' ? createBrotliDecompress(zlibOpts) : null;
  if (!decoder && encoding !== 'identity' && encoding !== '') {
    response.destroy(); onAbort?.();
    return Promise.reject(new WebAccessError('unsupported_type', 'Unsupported content encoding'));
  }
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    const finish = (fn: () => void) => { if (!settled) { settled = true; fn(); } };
    let wireSize = 0;
    if (decoder) {
      response.on('data', (chunk: Buffer) => {
        wireSize += chunk.length;
        if (wireSize > MAX_BYTES) {
          finish(() => reject(new WebAccessError('too_large', 'Response exceeds size limit')));
          onAbort?.(); response.destroy(); decoder.destroy();
        }
      });
    }
    const stream: NodeJS.ReadableStream & { destroy(): unknown } = decoder ? response.pipe(decoder) : response;
    const chunks: Buffer[] = []; let size = 0;
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) {
        finish(() => reject(new WebAccessError('too_large', 'Response exceeds size limit')));
        onAbort?.(); response.destroy(); stream.destroy();
      } else chunks.push(chunk);
    });
    stream.on('end', () => finish(() => resolvePromise(Buffer.concat(chunks))));
    stream.on('error', (err: NodeJS.ErrnoException) => {
      finish(() => reject(err?.code === 'ERR_BUFFER_TOO_LARGE'
        ? new WebAccessError('too_large', 'Response exceeds size limit')
        : new WebAccessError(signal.aborted ? 'timeout' : 'http_error', signal.aborted ? 'Request cancelled or timed out' : 'Could not read response')));
    });
    response.on('error', () => finish(() => reject(new WebAccessError(signal.aborted ? 'timeout' : 'http_error', signal.aborted ? 'Request cancelled or timed out' : 'Could not read response'))));
  });
}
async function fetchPage(u: URL, signal: AbortSignal): Promise<{ status: number; location?: string; contentType: string; charset?: string; body: Buffer }> {
  const selected = await resolve(u, signal);
  if (signal.aborted) throw new WebAccessError('timeout', 'Request cancelled or timed out');
  return new Promise((resolvePromise, reject) => {
    let settled = false;
    const finish = (fn: () => void) => { if (!settled) { settled = true; fn(); } };
    const request = u.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = request(u, { signal, agent: false, family: selected.family, headers: { 'user-agent': 'Peyk-Research/1.0', accept: 'text/html, application/xhtml+xml, text/plain, application/pdf', 'accept-encoding': 'gzip, deflate, br' }, lookup: (_host, _opts, cb) => cb(null, selected.address, selected.family) }, response => {
      const status = response.statusCode || 0;
      const location = response.headers.location;
      const rawContentType = response.headers['content-type'] || '';
      const contentType = rawContentType.split(';')[0].trim().toLowerCase();
      const charset = parseCharset(rawContentType);
      if (status >= 300 && status < 400) {
        finish(() => resolvePromise({ status, location, contentType, charset, body: Buffer.alloc(0) }));
        response.destroy(); req.destroy(); return;
      }
      if (status < 200 || status >= 300) {
        finish(() => reject(new WebAccessError('http_error', `HTTP ${status}`)));
        response.destroy(); req.destroy(); return;
      }
      if (!['text/html', 'application/xhtml+xml', 'text/plain', 'application/pdf'].includes(contentType)) {
        finish(() => reject(new WebAccessError('unsupported_type', 'Unsupported content type')));
        response.destroy(); req.destroy(); return;
      }
      readEncodedStream(response, response.headers['content-encoding'], signal, () => req.destroy()).then(
        body => finish(() => resolvePromise({ status, location, contentType, charset, body })),
        err => finish(() => reject(err))
      );
    });
    req.on('error', () => finish(() => reject(new WebAccessError(signal.aborted ? 'timeout' : 'http_error', signal.aborted ? 'Request cancelled or timed out' : 'Request failed'))));
    req.end();
  });
}
const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'head', 'template']);
const BLOCK_TAGS = new Set(['p', 'div', 'br', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'tr', 'article', 'section', 'blockquote']);
const PUB_DATE_META = /^(article:published_time|datepublished|date|pubdate|dc\.date|dc\.date\.issued)$/i;
export function htmlText(html: string): { title: string; text: string; publishedAt?: string } {
  const titleParts: string[] = [];
  const textParts: string[] = [];
  let publishedAt: string | undefined;
  let skipDepth = 0;
  let svgDepth = 0;
  let titleDepth = 0;
  let hasTitle = false;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === 'meta' && !publishedAt) {
        if (PUB_DATE_META.test(attrs.property || attrs.name || attrs.itemprop || '') && attrs.content) {
          publishedAt = attrs.content.trim() || undefined;
        }
      }
      if (name === 'svg') svgDepth++;
      if (name === 'title' && svgDepth === 0 && !hasTitle) titleDepth++;
      if (SKIP_TAGS.has(name)) skipDepth++;
      else if (skipDepth === 0 && BLOCK_TAGS.has(name)) textParts.push('\n');
    },
    ontext(chunk) {
      if (titleDepth > 0) titleParts.push(chunk);
      else if (skipDepth === 0) textParts.push(chunk);
    },
    onclosetag(name) {
      if (name === 'title' && titleDepth > 0) { titleDepth--; if (titleDepth === 0) hasTitle = true; }
      if (name === 'svg' && svgDepth > 0) svgDepth--;
      if (SKIP_TAGS.has(name) && skipDepth > 0) skipDepth--;
      else if (skipDepth === 0 && BLOCK_TAGS.has(name)) textParts.push('\n');
    }
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true, recognizeSelfClosing: true });
  parser.write(html);
  parser.end();
  const title = titleParts.join('').replace(/\s+/g, ' ').trim();
  const text = textParts.join('').replace(/[^\S\n]+/g, ' ').replace(/\n(?: *\n)+/g, '\n\n').trim();
  return { title, text, publishedAt };
}
export async function readPage(url: string, opts: { signal?: AbortSignal; fallbackApiKey?: string } = {}): Promise<PageContent> {
  const signal = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(opts.signal ? [opts.signal] : [])]);
  let current = parseUrl(url);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const result = await fetchPage(current, signal);
    if (result.status >= 300 && result.status < 400) {
      if (!result.location || redirects === 5) throw new WebAccessError('http_error', 'Invalid or excessive redirects');
      let next: string; try { next = new URL(result.location, current).href; } catch { throw new WebAccessError('bad_url', 'Invalid redirect'); }
      current = parseUrl(next); continue;
    }
    const isHtml = result.contentType === 'text/html' || result.contentType === 'application/xhtml+xml';
    let title = '', text = '', publishedAt: string | undefined, pages: string[] | undefined, truncated = false;
    if (result.contentType === 'application/pdf') {
      let pdf: { destroy?: () => Promise<void>; cleanup?: () => Promise<void> } | undefined;
      try {
        if (signal.aborted) throw new WebAccessError('timeout', 'Request cancelled or timed out');
        const { getDocumentProxy } = await import('unpdf');
        const doc = await getDocumentProxy(new Uint8Array(result.body));
        pdf = doc;
        pages = []; truncated = doc.numPages > MAX_PAGES;
        let pdfBytes = 0;
        for (let i = 1; i <= Math.min(doc.numPages, MAX_PAGES); i++) {
          if (signal.aborted) throw new WebAccessError('timeout', 'Request cancelled or timed out');
          const page = await doc.getPage(i);
          try {
            if (signal.aborted) throw new WebAccessError('timeout', 'Request cancelled or timed out');
            const content = await page.getTextContent();
            const parts: string[] = [];
            for (const item of content.items) {
              if (!item || typeof item !== 'object' || !('str' in item) || typeof item.str !== 'string') continue;
              const s = item.str;
              const bytes = Buffer.byteLength(s, 'utf8') + (parts.length ? 1 : 0);
              if (pdfBytes + bytes > MAX_BYTES) {
                const remain = Math.max(0, MAX_BYTES - pdfBytes);
                if (remain > 0) parts.push(Buffer.from(s, 'utf8').subarray(0, remain).toString('utf8'));
                pdfBytes = MAX_BYTES;
                truncated = true;
                break;
              }
              parts.push(s);
              pdfBytes += bytes;
            }
            pages.push(parts.join(' ').trim());
            if (pdfBytes >= MAX_BYTES) break;
          } finally {
            page.cleanup();
          }
        }
        text = pages.join('\n\n');
      } catch (err) {
        if (err instanceof WebAccessError) throw err;
        text = '';
      } finally {
        await (pdf?.destroy ? pdf.destroy() : pdf?.cleanup?.())?.catch(() => {});
      }
    } else if (result.contentType === 'text/plain') text = decodeBody(result.body, result.charset, false).trim();
    else ({ title, text, publishedAt } = htmlText(decodeBody(result.body, result.charset, true)));
    const jsOnly = isHtml && /^(?:please\s+)?(?:enable|turn on) javascript(?:\s+to (?:continue|view|use|access)(?:\s+(?:this|the) (?:site|page|website|app))?)?[.!\s]*$/i.test(text.trim());
    if (!text.trim() || jsOnly) {
      if (!isHtml || !opts.fallbackApiKey) throw new WebAccessError('no_text', 'No extractable text');
      const data = await provider('https://api.fetch.tinyfish.ai', {
        method: 'POST', headers: { 'content-type': 'application/json', 'X-API-Key': opts.fallbackApiKey },
        body: JSON.stringify({ urls: [current.href], format: 'markdown' })
      }, signal);
      const item = Array.isArray(data?.results) ? data.results.find((entry: any) => entry?.url === current.href) : undefined;
      if (!item) throw new WebAccessError('provider_error', 'TinyFish could not fetch this URL');
      if (typeof item.final_url !== 'string') throw new WebAccessError('provider_error', 'Invalid TinyFish fetch response');
      const finalUrl = parseUrl(item.final_url);
      await resolve(finalUrl, signal);
      if (typeof item.text !== 'string' || !item.text.trim()) throw new WebAccessError('no_text', 'No extractable text');
      if (Buffer.byteLength(item.text, 'utf8') > MAX_BYTES) throw new WebAccessError('too_large', 'Response exceeds size limit');
      return { url, finalUrl: finalUrl.href, title: typeof item.title === 'string' ? item.title : title, text: item.text,
        publishedAt: typeof item.published_date === 'string' ? item.published_date : publishedAt, contentType: 'text/plain', truncated: false };
    }
    return { url, finalUrl: current.href, title, text, publishedAt, contentType: result.contentType, pages, truncated };
  }
  throw new WebAccessError('http_error', 'Excessive redirects');
}

async function provider(url: string, init: RequestInit, signal?: AbortSignal): Promise<any> {
  const combined = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]);
  try {
    const response = await fetch(url, { ...init, signal: combined, redirect: 'error' });
    if (!response.ok) throw new WebAccessError('provider_error', response.status === 429 ? 'Provider rate limit reached (HTTP 429)' : response.status === 402 ? 'Provider allowance exhausted (HTTP 402)' : `Provider returned HTTP ${response.status}`);
    const chunks: Uint8Array[] = []; let size = 0;
    if (response.body) for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES * 6 + 1024 * 1024) throw new WebAccessError('too_large', 'Provider response exceeds size limit');
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (err) {
    if (err instanceof WebAccessError) throw err;
    throw new WebAccessError(combined.aborted ? 'timeout' : 'provider_error', combined.aborted ? 'Search cancelled or timed out' : 'Search provider failed');
  }
}
function resultLimit(n: number | undefined): number { return Number.isFinite(n) ? Math.max(1, Math.min(20, Math.floor(n!))) : 10; }
export async function searchWeb(query: string, opts: { apiKey: string; provider?: SearchProvider; maxResults?: number; signal?: AbortSignal }): Promise<SearchHit[]> {
  if ((opts.provider ?? 'tinyfish') === 'tinyfish') {
    if (query.length > 2000) throw new WebAccessError('provider_error', 'TinyFish search query exceeds 2000 characters');
    const url = new URL('https://api.search.tinyfish.ai'); url.searchParams.set('query', query);
    const data = await provider(url.href, { headers: { 'X-API-Key': opts.apiKey } }, opts.signal);
    if (!Array.isArray(data?.results)) throw new WebAccessError('provider_error', 'Invalid TinyFish search response');
    return data.results.filter((r: any) => typeof r?.url === 'string' && typeof r?.title === 'string')
      .slice(0, resultLimit(opts.maxResults)).map((r: any) => ({ url: r.url, title: r.title,
        snippet: typeof r.snippet === 'string' ? r.snippet : '', ...(typeof r.date === 'string' ? { publishedAt: r.date } : {}) }));
  }
  const data = await provider('https://api.tavily.com/search', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` }, body: JSON.stringify({ query, max_results: resultLimit(opts.maxResults), search_depth: 'basic' }) }, opts.signal);
  if (!Array.isArray(data?.results)) throw new WebAccessError('provider_error', 'Invalid Tavily response');
  return data.results.filter((r: any) => typeof r?.url === 'string' && typeof r?.title === 'string').map((r: any) => ({ url: r.url, title: r.title, snippet: typeof r.content === 'string' ? r.content : '', ...(typeof r.published_date === 'string' ? { publishedAt: r.published_date } : {}) }));
}
function abstractText(index: unknown): string | undefined {
  if (!index || typeof index !== 'object' || Array.isArray(index)) return undefined;
  const words: string[] = [];
  for (const [word, positions] of Object.entries(index)) if (Array.isArray(positions)) for (const pos of positions) if (Number.isInteger(pos) && pos >= 0 && pos < 100000) words[pos] = word;
  return words.filter(Boolean).join(' ') || undefined;
}
export async function searchScholar(query: string, opts: { maxResults?: number; signal?: AbortSignal } = {}): Promise<ScholarHit[]> {
  const url = new URL('https://api.openalex.org/works'); url.searchParams.set('search', query); url.searchParams.set('per-page', String(resultLimit(opts.maxResults)));
  const data = await provider(url.href, {}, opts.signal);
  if (!Array.isArray(data?.results)) throw new WebAccessError('provider_error', 'Invalid OpenAlex response');
  return data.results.filter((r: any) => typeof r?.id === 'string' && typeof r?.display_name === 'string').map((r: any) => {
    const abstract = abstractText(r.abstract_inverted_index);
    const source = r.primary_location?.source;
    const authors = Array.isArray(r.authorships) ? r.authorships.map((a: any) => a?.author?.display_name).filter((a: unknown) => typeof a === 'string') : [];
    return { url: r.doi || r.primary_location?.landing_page_url || r.id, title: r.display_name, snippet: abstract?.slice(0, 500) || '', ...(abstract ? { abstract } : {}), ...(typeof r.doi === 'string' ? { doi: r.doi } : {}), ...(typeof r.publication_year === 'number' ? { year: r.publication_year } : {}), ...(typeof r.publication_date === 'string' ? { publishedAt: r.publication_date } : {}), ...(typeof source?.display_name === 'string' ? { venue: source.display_name } : {}), ...(authors.length ? { authors } : {}), ...(typeof r.best_oa_location?.pdf_url === 'string' ? { openAccessUrl: r.best_oa_location.pdf_url } : typeof r.open_access?.oa_url === 'string' ? { openAccessUrl: r.open_access.oa_url } : {}), isPreprint: r.type === 'preprint' || source?.type === 'repository' && r.primary_location?.version === 'submittedVersion' };
  });
}
