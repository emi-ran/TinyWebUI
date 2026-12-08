/**
 * The file viewer: what is open in it, and the others it can step to. Images
 * and files open here, over the app, instead of in a new tab; anything can
 * open it (the transcript, the artifacts rail, the Files page, an admin's view
 * of a chat), and app/AppShell.vue draws it.
 */
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { Citation } from '../../../shared/citation.ts';
import type { Lane } from './attachments.ts';

/**
 * An image by its URL (a data: URL or /api/images/...); a stored document by
 * id, shown as uploaded where the browser can (a PDF), else as the text the
 * model reads; or text already in hand (an admin's look at a document).
 */
export type ViewItem =
  /** `edit` offers the editing tools: for a chat's picture, or one staged on a box (`key`, `lane`). */
  | { kind: 'image', name: string, src: string, edit?: { key?: string, lane?: Lane } }
  | { kind: 'document', name: string, id: string }
  | { kind: 'pdf', name: string, id: string }
  /** A text file of the Files library, shown by its own bytes (Markdown drawn, the rest as plain text). */
  | { kind: 'file', name: string, id: string }
  | { kind: 'text', name: string, text: string };

export const useViewer = defineStore('viewer', () => {
  const items = ref<ViewItem[]>([]);
  const index = ref(0);
  const docked = ref(false);
  const page = ref(0);
  let returnFocus: HTMLElement | null = null;
  const current = computed<ViewItem | null>(() => items.value[index.value] ?? null);

  /** Opens `list` at `at`; the arrows step through the rest of it. */
  function show(list: ViewItem[], at = 0) {
    docked.value = false; page.value = 0;
    items.value = list;
    index.value = Math.min(Math.max(at, 0), Math.max(list.length - 1, 0));
  }
  function showCitation(cite: Citation, dock: boolean, source: HTMLElement) {
    returnFocus = source;
    page.value = cite.page;
    docked.value = dock;
    const kind = cite.kind === 'file' ? 'pdf' : 'document';
    const old = current.value;
    if (!old || old.kind !== kind || old.id !== cite.id) items.value = [{ kind, id: cite.id, name: 'Source.pdf' }];
    index.value = 0;
  }
  const close = () => { items.value = []; index.value = 0; page.value = 0; returnFocus?.focus(); returnFocus = null; };
  /** One step back or forward, wrapping at the ends. */
  function step(by: number) {
    const n = items.value.length;
    if (n > 1) index.value = (index.value + by + n) % n;
  }

  return { items, index, current, docked, page, show, showCitation, close, step };
});
