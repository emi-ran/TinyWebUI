import { HttpError, json, readJson, oneOf } from '../http.ts';
import { documentConnection } from '../files/library.ts';
import { FEATURE } from '../../shared/features.ts';
import { READ_MODES } from '../../shared/files.ts';
import type { FilePagesReply, FilePageTextReply, ReadEstimateReply } from '../../shared/api.ts';
import type { Scope } from '../store/scope.ts';
import type { Route, RouteDeps } from './types.ts';
import { fileView } from './files.ts';

export function filePageRoutes({ store, library, config, fileProcessing }: Pick<RouteDeps, 'store' | 'library' | 'config' | 'fileProcessing'>): Route[] {
  const file = (id: string, userId: Scope) => {
    const row = store.files.get(id, userId);
    if (!row) throw new HttpError(404, 'File not found');
    return row;
  };
  const number = (s: string) => {
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n < 1 || n > config().pdfMaxPages) throw new HttpError(400, 'Invalid page number');
    return n;
  };
  const reply = (id: string, userId: Scope): FilePagesReply => ({
    file: fileView(store, file(id, userId), userId),
    pages: store.files.pageStatuses(id, userId).map(p => ({ page: p.page, status: p.status, hasText: !!p.text.trim(), hasImage: !!p.image_hash }))
  });
  return [
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/pages\/text\/(\d+)$/, feature: FEATURE.ATTACHMENTS, handle: ({ res, auth, params: [id, raw] }) => {
      file(id, auth.userId);
      const batch = number(raw), from = (batch - 1) * 25 + 1;
      return json(res, 200, { pages: store.files.pageRange(id, from, from + 24, auth.userId).map(p => ({ page: p.page, text: p.text, status: p.status })) } satisfies FilePageTextReply);
    } },
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/pages$/, feature: FEATURE.ATTACHMENTS, handle: ({ res, auth, params: [id] }) => json(res, 200, reply(id, auth.userId)) },
    { method: 'PUT', path: /^\/api\/files\/([\w.-]+)\/pages\/(\d+)$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id, raw] }) => {
      const row = file(id, auth.userId), page = number(raw), body = await readJson(req);
      if (file(id, auth.userId).page_count !== null) throw new HttpError(409, 'Page upload is complete');
      if (typeof body.text !== 'string' || typeof body.needsImage !== 'boolean') throw new HttpError(400, 'text and needsImage are required');
      if (row.page_count !== null && page > row.page_count) throw new HttpError(400, 'Page exceeds page count');
      const previous = store.files.getPage(id, page, auth.userId);
      if (previous?.status !== 'read' && previous?.status !== 'text') {
        store.files.upsertPage(id, { page, text: body.text, text_source: body.text.trim() ? 'layer' : null,
          status: body.text.trim() ? 'text' : body.needsImage ? 'needs_read' : 'text', error: null }, auth.userId);
      }
      return json(res, 200, reply(id, auth.userId));
    } },
    { method: 'PUT', path: /^\/api\/files\/([\w.-]+)\/pages\/(\d+)\/image$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id, raw] }) => {
      if (file(id, auth.userId).page_count !== null) throw new HttpError(409, 'Page upload is complete'); const page = number(raw);
      if (Number(req.headers['content-length']) > config().fileMaxMb * 1024 * 1024) throw new HttpError(413, 'File exceeds the upload limit');
      const controller = new AbortController();
      const closed = () => { if (!res.writableEnded) controller.abort(); };
      res.once('close', closed);
      try { await library.savePageImage(req, id, page, auth.userId, controller.signal); } finally { res.off('close', closed); }
      return json(res, 200, reply(id, auth.userId));
    } },
    { method: 'POST', path: /^\/api\/files\/([\w.-]+)\/pages\/done$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id] }) => {
      const row = file(id, auth.userId), body = await readJson(req);
      if (typeof body.pageCount !== 'number' || !Number.isSafeInteger(body.pageCount) || body.pageCount < 1 || body.pageCount > config().pdfMaxPages) throw new HttpError(400, 'Invalid page count');
      if (row.page_count !== null && row.page_count !== body.pageCount) throw new HttpError(409, 'Page count already set');
      const pages = store.files.pageStatuses(id, auth.userId);
      if (pages.length !== body.pageCount || pages.some((p, i) => p.page !== i + 1 || (p.status === 'needs_read' && !p.image_hash))) throw new HttpError(409, 'Upload every page and required page image first');
      if (row.page_count === null) {
        const unread = pages.filter(p => p.status === 'needs_read').length, model = documentConnection(config()).model;
        const mode = unread && model && unread <= config().pdfAutoReadPages ? 'all' : null;
        store.files.set(id, { page_count: body.pageCount, read_mode: mode,
          status: !unread ? 'ready' : !model ? 'partial' : mode ? 'processing' : 'awaiting_choice',
          error: unread && !model ? 'Document model is not configured; scanned pages have not been read' : null }, auth.userId);
        if (mode) fileProcessing.start(id, auth.userId);
      }
      return json(res, 200, reply(id, auth.userId));
    } },
    { method: 'POST', path: /^\/api\/files\/([\w.-]+)\/read$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id] }) => {
      const row = file(id, auth.userId), body = await readJson(req);
      if (!oneOf(body.mode, READ_MODES)) throw new HttpError(400, 'Invalid read mode');
      if (row.page_count === null) throw new HttpError(409, 'Page upload is not complete');
      const unread = store.files.pageStatuses(id, auth.userId).some(p => p.status === 'needs_read' || p.status === 'failed');
      if (body.mode !== 'paused' && unread && !documentConnection(config()).model) throw new HttpError(409, 'Document model is not configured');
      await fileProcessing.stop(id);
      if (!store.files.get(id, auth.userId)) throw new HttpError(404, 'File not found');
      if (body.mode === 'all') for (const p of store.files.pageStatuses(id, auth.userId)) if (p.status === 'failed') store.files.upsertPage(id, { page: p.page, status: 'needs_read', error: null }, auth.userId);
      const needsJob = body.mode === 'all' ? unread : body.mode === 'on_demand' && !row.outline_json && !!documentConnection(config()).model;
      store.files.set(id, { read_mode: body.mode, status: needsJob ? 'processing' : unread ? 'partial' : 'ready', error: null }, auth.userId);
      if (needsJob) fileProcessing.start(id, auth.userId);
      return json(res, 200, reply(id, auth.userId));
    } },
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/read-estimate$/, feature: FEATURE.ATTACHMENTS, handle: ({ res, auth, params: [id] }) => {
      file(id, auth.userId);
      const pages = store.files.pageStatuses(id, auth.userId).filter(p => p.status === 'needs_read' || p.status === 'failed').length;
      return json(res, 200, { pages, model: documentConnection(config()).model, estimatedInputTokens: pages * 1500, estimatedOutputTokens: pages * 1000, rough: true } satisfies ReadEstimateReply);
    } }
  ];
}
