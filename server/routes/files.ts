import { pipeline } from 'node:stream/promises';
import { json, readJson, HttpError, RAW_TYPE } from '../http.ts';
import { documentConnection } from '../files/library.ts';
import { buildBody, streamChunks } from '../harness/provider.ts';
import { FEATURE } from '../../shared/features.ts';
import { fileKind, fileExtension, validFileName, validUploadFileName } from '../../shared/files.ts';
import type { FileRow } from '../store/files.ts';
import type { Scope } from '../store/scope.ts';
import type { FileInfo, FileLimitsReply, FileReply, FilesReply, TestReply, FileVersionsReply, FileVersionRestoreReply } from '../../shared/api.ts';
import type { Route, RouteDeps } from './types.ts';
import type { ServerResponse } from 'node:http';

async function whileConnected<T>(res: ServerResponse, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const closed = () => { if (!res.writableEnded) controller.abort(); };
  res.once('close', closed);
  try { return await run(controller.signal); } finally { res.off('close', closed); }
}

export function fileView(store: RouteDeps['store'], file: FileRow, userId: Scope): FileInfo {
  return ({
    id: file.id, projectId: file.project_id, name: file.name, mime: file.mime, kind: file.kind,
    size: file.size, storage: file.storage, source: file.source, status: file.status, error: file.error,
    pageCount: file.page_count, pagesRead: store.files.pageStatuses(file.id, userId).filter(p => p.status === 'read' || p.status === 'text').length,
    readMode: file.read_mode, createdAt: file.created_at, chatId: file.chat_id
  });
}
export function fileRoutes({ library, store, config, fileProcessing }: Pick<RouteDeps, 'library' | 'store' | 'config' | 'fileProcessing'>): Route[] {
  const view = (file: FileRow, userId: Scope) => fileView(store, file, userId);
  const versions = (id: string, userId: Scope) => store.files.versions(id, userId).map(v => ({ version: v.version, size: v.size, createdAt: v.created_at, current: v.current }));
  const serve = async (res: ServerResponse, file: FileRow, hash: string, size: number, raw: boolean) => {
    const stream = await library.open(hash);
    if (raw) { res.writeHead(200, { 'content-type': RAW_TYPE, 'content-length': size, 'x-content-type-options': 'nosniff' }); return pipeline(stream, res); }
    const extension = file.name.toLowerCase().match(/\.([^.]+)$/)?.[1] || '';
    const safeTypes: Record<string, string[]> = { 'application/pdf': ['pdf'], 'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/gif': ['gif'], 'image/webp': ['webp'], 'text/plain': ['txt', 'md', 'log'], 'audio/mpeg': ['mp3'], 'audio/wav': ['wav'], 'audio/ogg': ['ogg'] };
    const inline = Boolean(safeTypes[file.mime]?.includes(extension));
    const name = encodeURIComponent(file.name).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.writeHead(200, { 'content-type': inline ? file.mime : 'application/octet-stream', 'content-length': size, 'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${name}`, 'x-content-type-options': 'nosniff' });
    await pipeline(stream, res);
  };
  return [
    { method: 'GET', path: /^\/api\/files\/limits$/, feature: FEATURE.ATTACHMENTS, handle: async ({ res, auth }) => {
      const cfg = config(), usage = await library.usage(auth.userId);
      return json(res, 200, { fileMaxBytes: cfg.fileMaxMb * 1024 * 1024, pdfMaxPages: cfg.pdfMaxPages,
        pdfAutoReadPages: cfg.pdfAutoReadPages, keepOriginalImages: cfg.keepOriginalImages,
        quotaBytes: usage.quotaBytes, usedBytes: usage.totalBytes, canAutoRead: Boolean(documentConnection(cfg).model) } satisfies FileLimitsReply);
    } },
    { method: 'GET', path: /^\/api\/storage\/usage$/, feature: FEATURE.ATTACHMENTS, handle: async ({ res, auth }) => json(res, 200, await library.usage(auth.userId)) },
    { method: 'POST', path: /^\/api\/storage\/test$/, feature: FEATURE.SETTINGS, handle: async ({ res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'only an admin can test storage' });
      return json(res, 200, await library.testR2());
    } },
    { method: 'POST', path: /^\/api\/files\/test-model$/, feature: FEATURE.SETTINGS, handle: async ({ res, auth }) => {
      if (!auth.isAdmin) return json(res, 403, { error: 'only an admin can test the document model' });
      const connection = documentConnection(config());
      if (!connection.model || !connection.baseUrl) return json(res, 200, { ok: false, message: 'Document model and endpoint are required' } satisfies TestReply);
      try {
        const provider = { ...connection, baseUrl: connection.baseUrl.replace(/\/+$/, ''), systemPrompt: '', maxTokens: 8, cache: false };
        const body = buildBody(provider, { turn: [{ role: 'user', content: 'Reply OK.' }], tools: [], lastCall: true, epochIndex: -1 }, new Set(['stream_options']));
        const response = await fetch(`${provider.baseUrl}/chat/completions`, { method: 'POST', signal: AbortSignal.timeout(10000),
          headers: { 'content-type': 'application/json', ...(provider.apiKey ? { authorization: `Bearer ${provider.apiKey}` } : {}) }, body: JSON.stringify(body) });
        if (!response.ok || !response.body) throw new Error('model request failed');
        let answered = false;
        for await (const chunk of streamChunks(response)) {
          if (chunk.error) throw new Error('model returned an error');
          if (chunk.choices?.some(choice => choice.delta?.content)) answered = true;
        }
        return json(res, 200, { ok: answered, message: answered ? 'Document model responded' : 'Document model returned no text' } satisfies TestReply);
      } catch { return json(res, 200, { ok: false, message: 'Document model request failed; check the endpoint, model and credentials' } satisfies TestReply); }
    } },
    { method: 'GET', path: /^\/api\/files$/, feature: FEATURE.ATTACHMENTS, handle: ({ res, auth, url }) => {
      const projectId = url.searchParams.get('projectId') || null;
      if (projectId && !store.projects.get(projectId, auth.userId)) throw new HttpError(404, 'Project not found');
      return json(res, 200, { files: store.files.list(auth.userId, projectId).map(f => view(f, auth.userId)) } satisfies FilesReply);
    } },
    { method: 'POST', path: /^\/api\/files$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, url }) => {
      const name = url.searchParams.get('name')?.trim();
      if (!validUploadFileName(name)) throw new HttpError(400, 'A valid file name is required');
      if (Number(req.headers['content-length']) > config().fileMaxMb * 1024 * 1024) throw new HttpError(413, 'File exceeds the upload limit');
      const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';', 1)[0].trim().toLowerCase().slice(0, 255);
      const file = await whileConnected(res, signal => library.save(req, { projectId: url.searchParams.get('projectId') || null,
        chatId: url.searchParams.get('chatId') || null, name, mime, kind: fileKind(mime, name), source: 'upload' }, auth.userId, signal));
      return json(res, 200, { file: view(file, auth.userId), existing: file.existing } satisfies FileReply);
    } },
    { method: 'POST', path: /^\/api\/files\/([\w.-]+)\/original$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id] }) => {
      if (Number(req.headers['content-length']) > config().fileMaxMb * 1024 * 1024) throw new HttpError(413, 'File exceeds the upload limit');
      const file = await whileConnected(res, signal => library.saveOriginal(req, id, auth.userId, signal));
      return json(res, 200, { file: view(file, auth.userId), existing: false } satisfies FileReply);
    } },
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/versions$/, feature: FEATURE.ATTACHMENTS, handle: ({ res, auth, params: [id] }) => {
      if (!store.files.get(id, auth.userId)) throw new HttpError(404, 'File not found');
      return json(res, 200, { versions: versions(id, auth.userId) } satisfies FileVersionsReply);
    } },
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/versions\/(\d+)\/content$/, feature: FEATURE.ATTACHMENTS, handle: async ({ res, auth, url, params: [id, n] }) => {
      const file = store.files.get(id, auth.userId); if (!file) throw new HttpError(404, 'File not found');
      const version = store.files.versions(id, auth.userId).find(v => v.version === Number(n)); if (!version) throw new HttpError(404, 'Version not found');
      return serve(res, file, version.hash, version.size, url.searchParams.has('raw'));
    } },
    { method: 'POST', path: /^\/api\/files\/([\w.-]+)\/versions\/(\d+)\/restore$/, feature: FEATURE.ATTACHMENTS, handle: async ({ res, auth, params: [id, n] }) => {
      if (!store.files.get(id, auth.userId)) throw new HttpError(404, 'File not found');
      try {
        const result = await library.restoreVersion(id, Number(n), auth.userId);
        return json(res, 200, { file: view(result.file, auth.userId), versions: versions(id, auth.userId) } satisfies FileVersionRestoreReply);
      } catch (err) { if (err instanceof HttpError) throw err; throw new HttpError(400, err instanceof Error ? err.message : 'Restore failed'); }
    } },
    { method: 'GET', path: /^\/api\/files\/([\w.-]+)\/content$/, feature: FEATURE.ATTACHMENTS, handle: async ({ url, res, auth, params: [id] }) => {
      const file = store.files.get(id, auth.userId); if (!file) throw new HttpError(404, 'File not found');
      return serve(res, file, file.hash, file.size, url.searchParams.has('raw'));
    } },
    { method: 'PATCH', path: /^\/api\/files\/([\w.-]+)$/, feature: FEATURE.ATTACHMENTS, handle: async ({ req, res, auth, params: [id] }) => {
      const file = store.files.get(id, auth.userId); if (!file) throw new HttpError(404, 'File not found');
      const { name } = await readJson(req);
      if (!validFileName(name) || fileExtension(name.trim()) !== fileExtension(file.name) || !name.trim().slice(0, name.trim().length - fileExtension(name.trim()).length).trim()) throw new HttpError(400, 'A valid file name with the original extension is required');
      try { return json(res, 200, { file: view(store.files.rename(id, name.trim(), auth.userId)!, auth.userId), existing: false } satisfies FileReply); }
      catch (err) { if (err instanceof Error && err.message === 'File name is too long') throw new HttpError(400, err.message); throw err; }
    } },
    { method: 'DELETE', path: /^\/api\/files\/([\w.-]+)$/, feature: FEATURE.ATTACHMENTS, handle: async ({ res, auth, params: [id] }) => {
      if (!store.files.get(id, auth.userId)) throw new HttpError(404, 'File not found');
      await fileProcessing.stop(id);
      await library.remove(id, auth.userId); return json(res, 200, { ok: true });
    } }
  ];
}
