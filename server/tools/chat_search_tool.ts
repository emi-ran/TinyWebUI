import { CORPUS } from '../store/index.ts';
import type { Retrieval } from '../retrieval/retrieval.ts';
import type { ToolArgs, ToolContext, ToolDef } from './types.ts';
import { visibleFiles } from './file_tools.ts';

/**
 * search_chats -- lets the model look up the user's earlier conversations:
 * what they asked and the answer they finally got. Ranked by the same
 * retrieval engine as read_document (retrieval.js, 'chats' corpus), so it is
 * lexical, dense or hybrid with retrieval.mode. Only the asking chat's owner's
 * chats are searched, and never the asking chat itself -- that one is already
 * in context (and expand_context reads what compaction folded away). A chat
 * in an isolated project searches only chats in that project; every other
 * chat searches everything except isolated projects' chats, its own project first.
 */

export const SEARCH_CHATS = 'search_chats';

const MAX_RESULTS = 10;

export function chatSearchToolDef(): ToolDef {
  return {
    type: 'function',
    function: {
      name: SEARCH_CHATS,
      description: "Search earlier conversations by topic or date. From an isolated project, only that project's chats; otherwise everything except isolated projects' chats, own project first.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, in plain words.' },
          after: { type: 'string', description: 'First day, YYYY-MM-DD (inclusive).' },
          before: { type: 'string', description: 'Last day, YYYY-MM-DD (inclusive).' },
          limit: { type: 'integer', description: `How many turns to return, 1-${MAX_RESULTS} (default 5).` }
        },
        required: []
      }
    }
  };
}

function day(ms: number | null | undefined, timeZone?: string): string {
  if (ms == null) return 'undated';
  const tz = timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const part = (name: string) => parts.find((p) => p.type === name)?.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch { return new Date(ms).toISOString().slice(0, 10); }
}
function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function clip(text: unknown, max: number) {
  const t = String(text || '').trim();
  return t.length > max ? `${t.slice(0, max)}… [${(t.length - max).toLocaleString('en-US')} more chars]` : t;
}

/** Runs one search. Returns a string, like every other tool result. */
export async function callSearchChats(args: ToolArgs, { store, retrieval, chatId, timeZone, budget = 8000, includeLibrary = true }:
  Pick<ToolContext, 'store' | 'chatId'> & { retrieval: Retrieval; timeZone?: string; budget?: number; includeLibrary?: boolean }): Promise<string> {
  const query = String(args?.query || '').trim();
  // Many models fill an optional field they are not using with '' or null.
  const after = args.after || undefined, before = args.before || undefined;
  if ((after !== undefined && !validDay(after)) || (before !== undefined && !validDay(before))) return 'Error: dates must be valid YYYY-MM-DD values.';
  if (after && before && after > before) return 'Error: after must not be later than before.';
  if (!query && !after && !before) return 'Error: query or a date is required.';
  const limit = Math.min(MAX_RESULTS, Math.max(1, Number.parseInt(args?.limit, 10) || 5));
  const asking = chatId ? store.chats.byId(chatId) : null;
  if (!asking) return 'Error: conversation not found.';
  const owner = asking.user_id;
  const inRange = (ms: number) => { const d = day(ms, timeZone); return (!after || d >= after) && (!before || d <= before); };
  const files = (id: string) => {
    const visible = visibleFiles(store, chatId, owner);
    if (!visible) return 'none';
    const entries = new Map<string, string>();
    for (const item of store.documents.list(id)) {
      const doc = store.documents.get(item.id, owner); if (!doc) continue;
      const linked = doc.file_id && visible.files.find(f => f.id === doc.file_id);
      if (linked && includeLibrary) entries.set(linked.id, `${linked.name} (id: ${linked.id})`);
      else if (!doc.file_id && visible.documents.some(d => d.id === doc.id)) entries.set(doc.id, `${doc.filename} (id: ${doc.id})`);
    }
    if (includeLibrary) for (const f of visible.files.filter(f => f.chat_id === id)) entries.set(f.id, `${f.name} (id: ${f.id})`);
    return [...entries.values()].join(', ') || 'none';
  };
  if (!query) {
    // Ordered before the limit, so the asking chat's own project is not cut off by newer chats elsewhere.
    const own = (c: { folder: string | null }) => Boolean(asking.folder) && c.folder === asking.folder;
    const chats = store.chats.allFor(owner).filter((c) => c.id !== chatId && store.projects.canReadChat(asking, c) && inRange(c.created_at))
      .sort((a, b) => Number(own(b)) - Number(own(a)) || b.created_at - a.created_at).slice(0, limit);
    if (!chats.length) return '[search_chats \u00b7 no earlier conversations in this period]';
    return [`[search_chats \u00b7 ${chats.length} conversation(s)]`, ...chats.map((c) => `--- "${c.title}" \u00b7 ${day(c.created_at, timeZone)} \u00b7 chat ${c.id} ---\nFiles: ${files(c.id)}`)].join('\n\n');
  }
  const scope = { userId: owner, excludeChatId: chatId, folder: null };
  const candidates = store.turns.ids(owner, scope).length;
  const found = await retrieval.search(CORPUS.CHATS, scope, query, candidates);
  const current = store.chats.get(chatId, owner);
  if (!current) return 'Error: conversation not found.';
  const hits = found.filter((h) => {
    const target = store.chats.get(h.chatId, owner);
    return target && store.projects.canReadChat(current, target) && inRange(h.createdAt);
  });
  if (current.folder) hits.sort((a, b) => Number(store.chats.byId(b.chatId)?.folder === current.folder) - Number(store.chats.byId(a.chatId)?.folder === current.folder));
  const selected = hits.slice(0, limit);
  if (!selected.length) return `[search_chats \u00b7 no earlier conversation matches "${query}"]\nTry other words for the same topic.`;
  const out = [`[search_chats \u00b7 ${selected.length} turn(s) matching "${query}"]`];
  const share = Math.max(400, Math.floor((budget - out[0].length) / selected.length) - 120);
  for (const h of selected) {
    const q = clip(h.question, Math.min(600, Math.floor(share / 3)));
    const a = h.answer ? clip(h.answer, share - q.length) : '(no answer recorded)';
    out.push(`--- "${h.chatTitle}" \u00b7 ${day(h.createdAt, timeZone)} \u00b7 chat ${h.chatId} ---\nFiles: ${files(h.chatId)}\nQ: ${q}\nA: ${a}`);
  }
  return out.join('\n\n');
}
