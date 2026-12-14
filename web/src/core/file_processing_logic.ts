import type { FilePageInfo } from '../../../shared/api.ts';
import { t } from '../i18n/i18n.ts';

/** Existing page metadata is enough to decide which page must be sent again. */
export function missingPages(count: number, pages: FilePageInfo[]): number[] {
  const byNumber = new Map(pages.map(page => [page.page, page]));
  return Array.from({ length: count }, (_, i) => i + 1).filter(n => {
    const page = byNumber.get(n);
    return !page || page.status === 'pending' || (page.status === 'needs_read' && !page.hasImage);
  });
}

/** Whitespace and PDF replacement/control characters alone are not useful text. */
export function needsPageImage(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text);
}

export function fitImage(width: number, height: number, max = 2048): { width: number, height: number } {
  if (!(width > 0 && height > 0)) throw new Error(t('Image has invalid dimensions.'));
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

/**
 * The bytes of a `data:` URL. Decoded here: the page's policy refuses to fetch one.
 */
export function dataUrlBlob(url: string): Blob {
  const comma = url.indexOf(',');
  const [type = '', ...params] = url.slice('data:'.length, comma).split(';');
  const body = url.slice(comma + 1);
  if (!params.includes('base64')) return new Blob([decodeURIComponent(body)], { type });
  return new Blob([Uint8Array.from(atob(body), c => c.charCodeAt(0))], { type });
}

/** A file name for a picture known only by its description. */
export function imageFileName(name: string, type: string): string {
  const base = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').trim().slice(0, 80).trim() || 'image';
  if (/\.(png|jpe?g|gif|webp|svg)$/i.test(base)) return base;
  const ext = /^image\/(png|jpeg|gif|webp|svg)/.exec(type)?.[1];
  return ext ? `${base}.${ext === 'jpeg' ? 'jpg' : ext}` : base;
}

export const DOWNLOAD_ATTEMPTS = 3;
export const DOWNLOAD_FAILED = 'Could not download the file for processing: the server answer was missing or empty. A download manager or browser extension may have intercepted it; turn it off for this site and reload.';

/**
 * Asks again when an answer is not a complete 200: a download manager can answer
 * 204 with no body, which the server never sends. A declared length must match,
 * unless a proxy compressed the answer: the length is then not the body's.
 */
export async function downloadBytes(load: () => Promise<Response>, wait: (ms: number) => Promise<void>): Promise<Blob> {
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    const res = await load();
    if (res.status === 200) {
      const blob = await res.blob();
      const declared = res.headers.has('content-encoding') ? null : res.headers.get('content-length');
      if (blob.size > 0 && (declared === null || Number(declared) === blob.size)) return blob;
    } else await res.body?.cancel().catch(() => {});
    if (attempt < DOWNLOAD_ATTEMPTS) await wait(300 * attempt);
  }
  throw new Error(t(DOWNLOAD_FAILED));
}
