import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { FilePagesReply } from '../../../shared/api.ts';
import { api } from './api.ts';
import { t } from '../i18n/i18n.ts';
import { downloadBytes, fitImage, missingPages, needsPageImage } from './file_processing_logic.ts';

GlobalWorkerOptions.workerSrc = workerUrl;

async function sendImage(url: string, image: Blob, signal: AbortSignal) {
  const res = await fetch(url, { method: 'PUT', headers: { 'content-type': image.type }, body: image, signal });
  if (!res.ok) { const body = await res.json().catch(() => ({})); throw new Error(body.error ? t(String(body.error)) : t('Status {status}', { status: res.status })); }
}
function canvasBlob(canvas: HTMLCanvasElement, mime: string): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, mime, 0.85));
}

export async function extractPdf(id: string, maxPages: number, signal: AbortSignal, progress: (done: number, total: number) => void, source?: Blob) {
  const root = `/api/files/${encodeURIComponent(id)}`;
  const state = await api.get<FilePagesReply>(`${root}/pages`, { signal });
  if (state.file.pageCount !== null) return;
  const blob = source || await downloadBytes(() => fetch(`${root}/content?raw=1`, { signal }), ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const data = new Uint8Array(await blob.arrayBuffer());
  signal.throwIfAborted();
  const task = getDocument({ data, isEvalSupported: false, useWasm: false, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/' });
  const abort = () => { void task.destroy(); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > maxPages) throw new Error(t('PDF has {pages} pages; the limit is {limit}.', { pages: pdf.numPages, limit: maxPages }));
    const missing = missingPages(pdf.numPages, state.pages);
    let done = pdf.numPages - missing.length;
    progress(done, pdf.numPages);
    for (const number of missing) {
      signal.throwIfAborted();
      const page = await pdf.getPage(number);
      try {
        const content = await page.getTextContent();
        const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
        const needsImage = needsPageImage(text);
        await api.put(`${root}/pages/${number}`, { text, needsImage }, { signal });
        if (needsImage) {
          const natural = page.getViewport({ scale: 1 });
          const fitted = fitImage(natural.width, natural.height);
          const viewport = page.getViewport({ scale: Math.min(fitted.width / natural.width, fitted.height / natural.height) });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.floor(viewport.width)); canvas.height = Math.max(1, Math.floor(viewport.height));
          try {
            await page.render({ canvas, viewport }).promise;
            let blob = await canvasBlob(canvas, 'image/webp');
            if (!blob || blob.type !== 'image/webp') blob = await canvasBlob(canvas, 'image/jpeg');
            if (!blob || blob.type !== 'image/jpeg' && blob.type !== 'image/webp') throw new Error(t('Could not encode the PDF page image.'));
            await sendImage(`${root}/pages/${number}/image`, blob, signal);
          } finally { canvas.width = 0; canvas.height = 0; }
        }
      } finally { page.cleanup(); }
      progress(++done, pdf.numPages);
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    await api.post(`${root}/pages/done`, { pageCount: pdf.numPages }, { signal });
  } finally { signal.removeEventListener('abort', abort); await task.destroy(); }
}
