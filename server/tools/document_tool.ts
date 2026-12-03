import { ALL_USERS, CORPUS, type Store } from '../store/index.ts';
import { visibleFiles } from './file_tools.ts';
import type { DocumentRow } from '../store/documents.ts';
import type { Retrieval } from '../retrieval/retrieval.ts';
import type { ToolArgs, ToolContext, ToolDef } from './types.ts';

/**
 * read_document -- lets the model read text the user attached to the chat.
 *
 * Same shape as expand_context: a document is an opaque blob (extracted text
 * of whatever the user dropped in), scoped to the chat that owns it, read
 * either by a narrowing query or by paging through raw offsets. `query`
 * ranks the document's pre-split passages: FTS5 bm25() by default, or
 * small-to-big dense / hybrid retrieval when retrieval.mode asks for it
 * (retrieval.js). The tool's interface is the same in every mode.
 */

export const READ_DOCUMENT = 'read_document';

export function documentToolDef(): ToolDef {
  return {
    type: 'function',
    function: {
      name: READ_DOCUMENT,
      description: [
        'Read an attached document. Documents appear as',
        '"[Attached document: ... (id: <id>, ...)]" notes in the conversation.',
        '',
        'Give a query to search the document for relevant passages (best for',
        'long documents and specific questions), or use offset/limit to page through the',
        'raw text from the start. With neither, returns the beginning of the document.'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          document_id: {
            type: 'string',
            description: 'The id shown in the "[Attached document: ...]" note, e.g. "a1b2c3d4".'
          },
          query: {
            type: 'string',
            description: 'Free-text query. Returns the best-matching passages, ranked by relevance.'
          },
          offset: {
            type: 'integer',
            description: 'Character offset to start reading from. Ignored when query is given.'
          },
          limit: {
            type: 'integer',
            description: 'Maximum characters to return. Capped by the server budget.'
          }
        },
        required: ['document_id']
      }
    }
  };
}

function header(doc: DocumentRow, note: string) {
  return `[document ${doc.id} · ${doc.filename} · ${doc.char_len.toLocaleString('en-US')} chars · ${note}; page numbers are available only where explicitly marked in the text]`;
}

async function queryView(store: Store, retrieval: Retrieval | null, doc: DocumentRow, query: string, budget: number) {
  const hits = retrieval ? await retrieval.search(CORPUS.DOCUMENTS, { docId: doc.id }, query, 5) : store.documents.searchPassages(doc.id, query, 5);
  if (!hits.length) {
    return `${header(doc, `no match for "${query}"`)}\nTry a broader query, or read from the start with offset/limit.`;
  }
  const out = [header(doc, `${hits.length} passage(s) matching "${query}"`)];
  let used = out[0].length;
  for (const hit of hits) {
    const block = `--- passage ${hit.passageIdx} (offset ${hit.charStart.toLocaleString('en-US')}) ---\n${hit.body}`;
    if (used + block.length > budget) {
      out.push('… remaining matches omitted; narrow the query.');
      break;
    }
    out.push(block);
    used += block.length + 2;
  }
  return out.join('\n\n');
}

function windowView(doc: DocumentRow, offset: number, limit: number, budget: number) {
  const text = doc.content;
  const start = Math.max(0, Math.min(offset, text.length));
  const size = Math.min(limit > 0 ? limit : budget, budget);
  const slice = text.slice(start, start + size);
  const end = start + slice.length;
  const note = `chars ${start.toLocaleString('en-US')}–${end.toLocaleString('en-US')}`;
  const more = end < text.length
    ? `\n[… ${(text.length - end).toLocaleString('en-US')} chars remain; continue with offset=${end}.]`
    : '';
  return `${header(doc, note)}\n${slice}${more}`;
}

/** Runs one read. Returns a string, like every other tool result. */
export async function callReadDocument(args: ToolArgs, { store, retrieval = null, chatId, budget = 8000 }:
  Pick<ToolContext, 'store' | 'chatId'> & { retrieval?: Retrieval | null; budget?: number }): Promise<string> {
  const id = String(args?.document_id || '').trim();
  if (!id) return 'Error: document_id is required.';

  const doc = store.documents.get(id, ALL_USERS);
  if (!doc) return `Error: no document "${id}". Ids appear in the "[Attached document: ...]" note.`;
  const asking = store.chats.byId(chatId);
  const target = store.chats.byId(doc.chat_id);
  if (!asking || !target || !store.projects.canReadChat(asking, target) || (store.projects.projectFor(asking)?.file_access === 'isolated' && asking.id !== target.id && store.projects.projectFor(asking)?.id !== store.projects.projectFor(target)?.id)) return `Error: document "${id}" does not belong to this conversation or an accessible project.`;
  if (doc.file_id && asking.id !== target.id && !visibleFiles(store, chatId, asking.user_id)?.files.some(f => f.id === doc.file_id)) return `Error: document "${id}" does not belong to this conversation or an accessible project.`;
  if (asking.id !== target.id && !target.folder && store.messages.nextSeq(target.id) === 0 && store.documents.isPending(doc.id, target.user_id)) {
    return `Error: document "${id}" does not belong to this conversation or an accessible project.`;
  }

  // An edited library file supersedes the attachment's historical extraction.
  if (doc.file_id && store.files.versions(doc.file_id, asking.user_id).length > 1) {
    const page = store.files.getPage(doc.file_id, 1, asking.user_id);
    if (!page) return 'Error: current file text is unavailable.';
    const current = { ...doc, content: page.text, char_len: page.text.length };
    if (args.query) {
      const at = page.text.toLowerCase().indexOf(String(args.query).toLowerCase());
      if (at < 0) return '[No match in the current file.]';
      return windowView(current, Math.max(0, at - Math.floor(budget / 4)), budget, budget);
    }
    return windowView(current, Number(args.offset) || 0, Number(args.limit) || 0, budget);
  }

  if (args.query) {
    const result = await queryView(store, retrieval, doc, String(args.query), budget);
    const current = store.chats.byId(chatId), owner = store.chats.byId(doc.chat_id);
    if (!current || !owner || !store.projects.canReadChat(current, owner) || (store.projects.projectFor(current)?.file_access === 'isolated' && current.id !== owner.id && store.projects.projectFor(current)?.id !== store.projects.projectFor(owner)?.id)
      || (doc.file_id && current.id !== owner.id && !visibleFiles(store, chatId, current.user_id)?.files.some(f => f.id === doc.file_id))
      || (current.id !== owner.id && !owner.folder && store.messages.nextSeq(owner.id) === 0 && store.documents.isPending(doc.id, owner.user_id))) return `Error: document "${id}" is no longer accessible.`;
    return result;
  }
  return windowView(doc, Number(args.offset) || 0, Number(args.limit) || 0, budget);
}
