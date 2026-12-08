/**
 * The page's one way to call the JSON API. A non-2xx reply throws an Error
 * carrying the server's `error` text (or the bare status), plus `.status` for
 * the few callers that treat a particular code as fine.
 *
 * Streaming endpoints (/api/chat, /api/chats/:id/stream) are read as streams
 * and use fetch directly (core/sse.ts reads them). `blob` is for the few
 * binary reads (a stored image put back on the composer), `download` for
 * the exports that are saved as files.
 */

export type ApiError = Error & { status?: number };
// A reply whose shape is in shared/api.ts is asked for by name (api.get<ToolsReply>(...));
// the areas not moved there yet still read loose JSON.
type Json = any;

async function request<T>(method: string, url: string, body?: unknown, { signal }: { signal?: AbortSignal } = {}): Promise<T> {
  const init: RequestInit = { method, signal };
  if (body !== undefined) {
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
  return out;
}

type Opts = { signal?: AbortSignal };

/** Without a streaming save picker a full backup must be buffered, so the browser caps its size. */
export const BUFFERED_BACKUP_LIMIT = 256 * 1024 * 1024;
type SaveHandle = { createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> };
type SavePicker = (options: unknown) => Promise<SaveHandle>;
export function hasSavePicker(): boolean {
  return Boolean((window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker);
}

export const api = {
  get: <T = Json>(url: string, opts?: Opts) => request<T>('GET', url, undefined, opts),
  post: <T = Json>(url: string, body?: unknown, opts?: Opts) => request<T>('POST', url, body, opts),
  put: <T = Json>(url: string, body?: unknown, opts?: Opts) => request<T>('PUT', url, body, opts),
  patch: <T = Json>(url: string, body?: unknown, opts?: Opts) => request<T>('PATCH', url, body, opts),
  del: <T = Json>(url: string, opts?: Opts) => request<T>('DELETE', url, undefined, opts),
  delWith: <T = Json>(url: string, body: unknown) => request<T>('DELETE', url, body),
  async fullBackup(password: string, includeFiles = true): Promise<void> {
    const picker = (window as Window & { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
    const handle = picker ? await picker.call(window, { suggestedName: 'tinywebui-full-backup.zip',
      types: [{ description: 'ZIP archive', accept: { 'application/zip': ['.zip'] } }] }) : null;
    const res = await fetch('/api/full-backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password, includeFiles }) });
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
    }
    if (handle) {
      if (!res.body) throw new Error('The browser cannot stream this backup');
      const output = await handle.createWritable(), reader = res.body.getReader();
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          await output.write(part.value);
        }
        await output.close();
      } catch (err) { await output.abort(); throw err; }
      finally { reader.releaseLock(); }
      return;
    }
    // Without a streaming file picker the browser must buffer the download.
    const length = Number(res.headers.get('content-length'));
    if (!length || length > BUFFERED_BACKUP_LIMIT) {
      await res.body?.cancel();
      throw new Error('This browser can only download full backups up to 256 MiB; use a browser with a file save picker');
    }
    const href = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href, download: 'tinywebui-full-backup.zip' });
    a.click();
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  },
  async uploadFullBackup<T>(file: File, password: string): Promise<T> {
    const pass = new TextEncoder().encode(password), size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, pass.length);
    let res: Response;
    try {
      res = await fetch('/api/full-restore', { method: 'POST', headers: { 'content-type': 'application/octet-stream' },
        body: new Blob([size, pass, file], { type: 'application/octet-stream' }) });
    } finally { pass.fill(0); }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
    return out;
  },
  async blob(url: string, opts?: Opts): Promise<Blob> {
    const res = await fetch(url, { signal: opts?.signal });
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
    }
    return res.blob();
  },
  async postBlob(url: string, body: unknown, opts?: Opts): Promise<Blob> {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: opts?.signal });
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
    }
    return res.blob();
  },
  /**
   * Saves what a GET answers as a file, under the name the server gives it.
   * Fetched rather than linked so a refusal shows as an error here instead of
   * downloading the error's JSON.
   */
  async download(url: string, fallbackName: string): Promise<void> {
    const res = await fetch(url);
    if (!res.ok) {
      const out = await res.json().catch(() => ({}));
      throw Object.assign(new Error(out.error || String(res.status)), { status: res.status });
    }
    const disposition = res.headers.get('content-disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const name = star ? decodeURIComponent(star[1] as string) : fallbackName;
    const href = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href, download: name });
    a.click();
    // Revoked a moment later: some browsers start the save after click() returns.
    setTimeout(() => URL.revokeObjectURL(href), 10000);
  }
};
