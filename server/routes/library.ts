import { json, readJson } from '../http.ts';
import { FEATURE } from '../../shared/features.ts';
import type { SearchHitView, UsageReply, ProjectInfo, ProjectsReply, ProjectReply } from '../../shared/api.ts';
import type { ProjectRow } from '../store/projects.ts';
import type { Route, RouteDeps } from './types.ts';
import { deleteWork } from '../tools/command_tool.ts';

function projectView(p: ProjectRow): ProjectInfo {
  return { id: p.id, name: p.name, memoryMode: p.memory_mode, fileAccess: p.file_access, prompt: p.prompt, chatCount: p.chatCount, fileCount: p.fileCount };
}

/** The sidebar's search, usage statistics, and folders. */
export function libraryRoutes({ runs, store, library }: Pick<RouteDeps, 'runs' | 'store' | 'library'>): Route[] {
  return [
    // Full-text search across every stored message, for the sidebar's search
    // box. GET with a query string, so it is bookmarkable and cacheable like
    // any other read.
    { method: 'GET', path: /^\/api\/search$/, feature: FEATURE.SEARCH, handle: ({ res, auth, url }) => {
      const q = url.searchParams.get('q') || '';
      const limit = 30;
      // A chat mid-turn is still being written -- store.search would be
      // matching against text that has not settled, and openChat/rejoin is
      // not built to land a click in the middle of a live stream. Overfetch
      // and filter rather than ask the store to know about runs, which is a
      // server-only concept it has no business importing.
      const results = store.search.chats(q, limit * 2, auth.userId)
        .filter((r) => !runs.isRunning(r.chatId))
        .slice(0, limit);
      return json(res, 200, { results: results satisfies SearchHitView[] });
    } },

    // ?model= narrows every figure to one model; adding &provider= to one
    // upstream serving it.
    { method: 'GET', path: /^\/api\/usage$/, feature: FEATURE.STATISTICS, handle: ({ res, auth, url }) => {
      const q = url.searchParams;
      const filter = { model: q.get('model') || undefined, provider: q.has('provider') ? q.get('provider') : undefined };
      return json(res, 200, { days: store.usage.rollup(auth.userId, filter), statistics: store.usage.statistics(auth.userId, filter) } satisfies UsageReply);
    } },

    { method: 'GET', path: /^\/api\/projects$/, feature: FEATURE.FOLDERS, handle: ({ res, auth }) =>
      json(res, 200, { projects: store.projects.list(auth.userId).map(projectView) } satisfies ProjectsReply) },
    { method: 'POST', path: /^\/api\/projects$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth }) => {
      const body = await readJson(req);
      if (typeof body.name !== 'string' || !body.name.trim()) return json(res, 400, { error: 'project name required' });
      const name = body.name.trim().slice(0, 40);
      if (store.projects.getByName(name, auth.userId)) return json(res, 409, { error: 'there is already a project with that name' });
      if (body.prompt !== undefined && typeof body.prompt !== 'string') return json(res, 400, { error: 'prompt must be text' });
      if (body.memoryMode !== undefined && body.memoryMode !== 'shared' && body.memoryMode !== 'isolated') return json(res, 400, { error: 'invalid memory mode' });
      if (body.fileAccess !== undefined && body.fileAccess !== 'shared' && body.fileAccess !== 'isolated') return json(res, 400, { error: 'invalid file access' });
      let project = store.projects.create(name, auth.userId)!;
      if (body.prompt !== undefined || body.memoryMode !== undefined || body.fileAccess !== undefined) project = store.projects.update(project.id, { prompt: body.prompt as string | undefined, memoryMode: body.memoryMode as 'shared' | 'isolated' | undefined, fileAccess: body.fileAccess as 'shared' | 'isolated' | undefined }, auth.userId) as ProjectRow;
      return json(res, 200, { project: projectView(project) } satisfies ProjectReply);
    } },
    { method: 'PATCH', path: /^\/api\/projects\/([\w.-]+)$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth, params: [id] }) => {
      const body = await readJson(req);
      if (body.name !== undefined && (typeof body.name !== 'string' || !body.name.trim())) return json(res, 400, { error: 'project name cannot be blank' });
      if (body.prompt !== undefined && typeof body.prompt !== 'string') return json(res, 400, { error: 'prompt must be text' });
      if (body.memoryMode !== undefined && body.memoryMode !== 'shared' && body.memoryMode !== 'isolated') return json(res, 400, { error: 'invalid memory mode' });
      if (body.fileAccess !== undefined && body.fileAccess !== 'shared' && body.fileAccess !== 'isolated') return json(res, 400, { error: 'invalid file access' });
      const project = store.projects.update(id, { name: body.name as string | undefined, prompt: body.prompt as string | undefined, memoryMode: body.memoryMode as 'shared' | 'isolated' | undefined, fileAccess: body.fileAccess as 'shared' | 'isolated' | undefined }, auth.userId);
      if (project === 'taken') return json(res, 409, { error: 'there is already a project with that name' });
      if (!project) return json(res, 404, { error: 'no such project' });
      return json(res, 200, { project: projectView(project) } satisfies ProjectReply);
    } },
    { method: 'DELETE', path: /^\/api\/projects\/([\w.-]+)$/, feature: FEATURE.FOLDERS, handle: ({ res, auth, params: [id], url }) => {
      const files = url.searchParams.get('files');
      if (files !== 'delete' && files !== 'move') return json(res, 400, { error: 'files must be delete or move' });
      return store.projects.delete(id, files, auth.userId) ? json(res, 200, { deleted: 1 }) : json(res, 404, { error: 'no such project' });
    } },

    // Names stay a plain list (what moving a chat picks from); the folders
    // with instructions of their own come alongside, by name.
    { method: 'GET', path: /^\/api\/folders$/, feature: FEATURE.FOLDERS, handle: ({ res, auth }) =>
      json(res, 200, { folders: store.chats.listFolders(auth.userId), prompts: store.chats.folderPrompts(auth.userId) }) },

    { method: 'POST', path: /^\/api\/folders$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth }) => {
      const { name, prompt } = await readJson(req);
      if (typeof name !== 'string' || !name.trim()) return json(res, 400, { error: 'folder name required' });
      if (store.projects.getByName(name.trim().slice(0, 40), auth.userId)) return json(res, 409, { error: 'there is already a folder with that name' });
      if (prompt !== undefined && typeof prompt !== 'string') return json(res, 400, { error: 'prompt must be text' });
      const created = store.chats.createFolder(name, auth.userId);
      if (!created) return json(res, 400, { error: 'folder name required' });
      if (prompt) store.chats.updateFolder(created, { prompt }, auth.userId);
      return json(res, 200, { folder: created });
    } },

    // Rename a folder (its chats move with it) and/or set its instructions.
    // The name goes in the body: a folder name may hold any character.
    { method: 'PATCH', path: /^\/api\/folders$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth }) => {
      const { name, rename, prompt } = await readJson(req);
      if (typeof name !== 'string' || !name.trim()) return json(res, 400, { error: 'folder name required' });
      if (rename !== undefined && (typeof rename !== 'string' || !rename.trim())) return json(res, 400, { error: 'the new name cannot be blank' });
      if (prompt !== undefined && typeof prompt !== 'string') return json(res, 400, { error: 'prompt must be text' });
      const done = store.chats.updateFolder(name, { rename, prompt }, auth.userId);
      if (done === 'missing') return json(res, 404, { error: 'no such folder' });
      if (done === 'taken') return json(res, 409, { error: 'there is already a folder with that name' });
      return json(res, 200, { folder: done });
    } },

    // Which chats a folder holds, set in one go from its dialog: listed chats
    // join it, any it held that are not listed leave it for no folder.
    { method: 'PATCH', path: /^\/api\/folders\/chats$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth }) => {
      const { name, chatIds } = await readJson(req);
      if (typeof name !== 'string' || !name.trim()) return json(res, 400, { error: 'folder name required' });
      if (!Array.isArray(chatIds) || !chatIds.every((id) => typeof id === 'string')) return json(res, 400, { error: 'chatIds must be a list of chat ids' });
      const moved = store.chats.setFolderChats(name, chatIds, auth.userId);
      if (moved === 'missing') return json(res, 404, { error: 'no such folder' });
      return json(res, 200, { folder: name, chats: moved });
    } },

    // A folder goes: its chats leave it for no folder, or with `deleteChats`
    // are deleted with it. POST, as the name rides in the body (any character).
    { method: 'POST', path: /^\/api\/folders\/delete$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth }) => {
      const { name, deleteChats } = await readJson(req);
      if (typeof name !== 'string' || !name.trim()) return json(res, 400, { error: 'folder name required' });
      if (deleteChats !== undefined && typeof deleteChats !== 'boolean') return json(res, 400, { error: 'deleteChats must be true or false' });
      const project = store.projects.getByName(name, auth.userId);
      if (!project) return json(res, 404, { error: 'no such folder' });
      const deletedIds = deleteChats === true ? store.chats.allFor(auth.userId).filter(chat => chat.folder === name).map(chat => chat.id) : [];
      store.projects.delete(project.id, 'move', auth.userId, { withChats: deleteChats === true });
      await Promise.allSettled(deletedIds.map(id => deleteWork(library, id)));
      return json(res, 200, { folder: name, chats: project.chatCount, chatsDeleted: deleteChats === true });
    } },

    { method: 'POST', path: /^\/api\/chats\/([\w.-]+)\/organize$/, feature: FEATURE.FOLDERS, handle: async ({ req, res, auth, params: [chatId] }) => {
      const { folder, tags } = await readJson(req);
      const found = store.chats.get(chatId, auth.userId);
      if (!found) return json(res, 404, { error: 'no such chat' });
      const updated = store.chats.organize(chatId, { folder, tags }, auth.userId);
      return json(res, 200, { folder: updated!.folder });
    } }
  ];
}
