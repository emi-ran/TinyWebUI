import { fitImage } from './file_processing_logic.ts';
import { t } from '../i18n/i18n.ts';

import { api } from './api.ts';

/** Inspect container blocks, rather than searching compressed image bytes for markers. */
export function animatedImage(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'image/gif') {
    if (bytes.length < 13) throw new Error(t('Invalid GIF image.'));
    let p = 13 + ((bytes[10] & 0x80) ? 3 * (1 << ((bytes[10] & 7) + 1)) : 0), frames = 0;
    const blocks = () => { while (p < bytes.length) { const size = bytes[p++]; if (!size) return; p += size; } throw new Error(t('Invalid GIF image.')); };
    while (p < bytes.length) {
      const marker = bytes[p++];
      if (marker === 0x3b) return frames > 1;
      if (marker === 0x21) { p++; blocks(); continue; }
      if (marker !== 0x2c || p + 9 > bytes.length) throw new Error(t('Invalid GIF image.'));
      const packed = bytes[p + 8]; p += 9;
      if (packed & 0x80) p += 3 * (1 << ((packed & 7) + 1));
      p++; blocks(); if (++frames > 1) return true;
    }
    throw new Error(t('Invalid GIF image.'));
  }
  if (mime === 'image/webp') {
    if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...bytes.subarray(8, 12)) !== 'WEBP') throw new Error(t('Invalid WebP image.'));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let p = 12; p + 8 <= bytes.length;) {
      const tag = String.fromCharCode(...bytes.subarray(p, p + 4));
      const size = view.getUint32(p + 4, true);
      if (p + 8 + size > bytes.length) throw new Error(t('Invalid WebP image.'));
      if (tag === 'ANIM' || tag === 'ANMF' || (tag === 'VP8X' && size && (bytes[p + 8] & 2))) return true;
      p += 8 + size + (size % 2);
    }
  }
  return false;
}

class ImageDecodeError extends Error {}
function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, 0.85));
}

/** Re-encoding drops metadata; createImageBitmap applies EXIF orientation by default. */
export async function processImage(file: File): Promise<Blob> {
  const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1];
  const known: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' };
  const mime = file.type.toLowerCase() || known[extension || ''] || '';
  if (mime === 'image/svg+xml') return file.type ? file : new Blob([file], { type: mime });
  if ((mime === 'image/gif' || mime === 'image/webp') && animatedImage(new Uint8Array(await file.arrayBuffer()), mime)) return file.type ? file : new Blob([file], { type: mime });
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new ImageDecodeError(t('Could not decode this image in the browser.')); }
  try {
    const size = fitImage(bitmap.width, bitmap.height);
    const canvas = document.createElement('canvas'); canvas.width = size.width; canvas.height = size.height;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw new Error(t('Could not process this image.'));
      context.drawImage(bitmap, 0, 0, size.width, size.height);
      const type = mime === 'image/png' ? 'image/png' : 'image/webp';
      let blob = await encode(canvas, type);
      if (type === 'image/webp' && (!blob || blob.type !== type)) {
        context.globalCompositeOperation = 'destination-over';
        context.fillStyle = '#fff';
        context.fillRect(0, 0, size.width, size.height);
        blob = await encode(canvas, 'image/jpeg');
      }
      if (!blob || (type === 'image/png' ? blob.type !== type : !['image/webp', 'image/jpeg'].includes(blob.type))) throw new Error(t('Could not encode this image.'));
      return blob;
    } finally { canvas.width = 0; canvas.height = 0; }
  } finally { bitmap.close(); }
}

/** The existing server converter is the fallback for browser-unsupported HEIC/AVIF. */
export async function processImageWithFallback(file: File): Promise<Blob> {
  try { return await processImage(file); }
  catch (err) {
    if (!(err instanceof ImageDecodeError) || (!/\.(heic|heif|avif)$/i.test(file.name) && !/^image\/(heic|heif|avif)$/i.test(file.type))) throw err;
    const dataBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    const converted = await api.post<{ mime: string, data: string }>('/api/images/normalize', { mime: file.type, dataBase64 });
    if (!converted) throw new Error(t('Could not process this image.'));
    const bytes = Uint8Array.from(atob(converted.data), c => c.charCodeAt(0));
    return processImage(new File([bytes], file.name, { type: converted.mime }));
  }
}

export function imageName(name: string, mime: string): string {
  const extension: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
  const ext = extension[mime];
  return ext ? `${name.replace(/\.[^.]+$/, '')}.${ext}` : name;
}

export async function uploadOriginal(id: string, original: File): Promise<void> {
  const response = await fetch(`/api/files/${encodeURIComponent(id)}/original`, { method: 'POST', headers: { 'content-type': original.type || 'application/octet-stream' }, body: original });
  if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error ? t(String(body.error)) : t('Status {status}', { status: response.status })); }
}
