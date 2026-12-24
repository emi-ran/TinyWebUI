/**
 * The chat on screen: its transcript model, the run streaming into it, and
 * what is typed, queued or held for it. A run is the server's -- it outlives
 * this tab -- so the page only ever follows one: by sending, or by rejoining
 * a run already in flight from the top of its event buffer.
 */
import { DOCUMENT_ONLY, IMAGE_ONLY, isAttachmentOnly } from '../../../shared/attachment_only.ts';
import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import { api, type ApiError } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import { events } from '../core/sse.ts';
import { newId } from '../core/id.ts';
import { clearDrafts, loadDraft, saveDraft } from '../core/drafts.ts';
import { occupied } from '../core/reading.ts';
import {
  createModel, applyEvent, replay, finishTurn, beginTurn, addUser, UPLOADING, addError as modelError, adoptSeqs,
  type Model, type StreamEvent, type StoredMessage, type Doc, type Img, type QueueItem
} from '../model/turn_model.ts';
import { EVENT } from '../../../shared/events.ts';
import { isDictatedDraft } from '../model/dictation.ts';
import { useSession } from './session.ts';
import { useChats } from './chats.ts';
import { useAttachments, stagedName, saveChatOriginals, type Staged } from './attachments.ts';
import { useUi, type BusySend } from './ui.ts';
import { useFileProcessing } from './file_processing.ts';
import type { FileLimitsReply } from '../../../shared/api.ts';
import { wrapVoiceRequest } from '../../../shared/voice_request.ts';
import { FEATURE } from '../../../shared/features.ts';

// 409 on a reply means another tab settled it first; its done event updates this one.
const unless409 = (err: ApiError) => { if (err.status !== 409) throw err; };

// How a stream read ended. `lost`: it stopped before its turn did -- a dropped
// connection, a proxy cutting it -- while the run goes on server-side.
type Outcome = { next: boolean, lost: boolean };
// Every finished turn ends its stream with one of these.
const ENDS_TURN = new Set<string>([EVENT.DONE, EVENT.ERROR]);

const join = (...texts: string[]) => texts.filter(Boolean).join('\n\n');

type Held = { id: string, content: string };

/** A question or an answer being edited in place, named by its stored seq: an item's id changes when the chat is redrawn. */
export type QuestionEdit = { chatId: string, seq: number, text: string, docs: Set<string>, images: Set<number> };
export type AnswerEdit = { chatId: string, seq: number, text: string };

/**
 * A change to the history the person asked for, waiting on the dialog that
 * says what it will do. `itemId` is the transcript item it was asked on (the
 * question, or the answer's turn); `seq` is that question's stored seq.
 */
export type HistoryAction =
  | { kind: 'edit-question', itemId: string, seq: number, payload: Record<string, unknown> }
  | { kind: 'retry', itemId: string, seq: number, payload: Record<string, unknown> }
  | { kind: 'delete-question', itemId: string, seq: number }
  | { kind: 'delete-answer', itemId: string, seq: number }
  | { kind: 'edit-answer', itemId: string, seq: number, content: string }
  | { kind: 'fork', itemId: string, seq: number, at: 'question' | 'answer' };

export const useChat = defineStore('chat', () => {
  const model = ref<Model>(createModel());
  /** A turn is streaming into this view right now. */
  const busy = ref(false);
  const preparingFor = ref<Model | null>(null);
  const preparing = computed(() => preparingFor.value === model.value);
  /** The id of a chat being opened, while its history loads. */
  const loading = ref<string | null>(null);
  const draft = ref('');
  let recoveredVoiceDraft: string | null = null;
  /** The folder a new chat was started in: it is filed there with its first message. */
  const draftFolder = ref<string | null>(null);
  /**
   * The chat on screen is temporary: the server hides it from the list, the search and the backups, lets it
   * read memory but never write it, and it is deleted when the person leaves it. Only a chat with no
   * message yet can be switched; after that it is what it was started as.
   */
  const temporary = ref(false);
  /** Bumped to ask the composer for focus (after a turn, after New). */
  const focusTick = ref(0);
  /** After a turn, unless the person is selecting text or typing somewhere else: taking the focus would undo it. */
  const offerFocus = () => { if (!occupied()) focusTick.value++; };
  /** Bumped when the transcript should show its newest message even though the chat stays the same (a question asked again). */
  const landTick = ref(0);
  // Follow-ups held in the browser per chat until their send is clicked. They
  // survive switching chats, not a reload.
  const held = reactive(new Map<string, Held[]>());

  // The fetch reading a run's stream belongs to whichever view started it;
  // switching chats aborts it (the run goes on server-side).
  let viewCtrl: AbortController | null = null;
  // A slower earlier click must never replace the chat selected most recently.
  let loadCtrl: AbortController | null = null;

  const chatId = computed(() => model.value.chat.id);
  const empty = computed(() => model.value.items.length === 0 && !loading.value);
  const heldHere = computed(() => (chatId.value && held.get(chatId.value)) || []);

  /* ---------- drafts, one per chat ---------- */

  // Ids this page made up, which the server has not taken yet: until it does, what is typed belongs to the new chat.
  const unsent = new Set<string>();
  // Chats deleted here: nothing goes to them, or is kept for them.
  const gone = new Set<string>();
  // Files of a message that could not go out after its chat was left, by draft key, until that chat is opened again.
  const parked = new Map<string, Staged[]>();
  const draftUser = () => useSession().me.user?.id ?? '';
  const draftKey = (id: string | null) => (id && !unsent.has(id) ? id : '');
  // Sync, so a change is filed under the chat it was typed in even when the chat changes right after.
  watch(draft, (text) => { if (!temporary.value) saveDraft(draftUser(), draftKey(chatId.value), text); }, { flush: 'sync' });
  /** Fills the box with what was left in the chat now on screen. */
  function restoreDraft() { draft.value = temporary.value ? '' : loadDraft(draftUser(), draftKey(chatId.value)); }
  /** The chat was deleted: its unsent words go too. */
  function forgetDraft(id: string) {
    gone.add(id);
    parked.delete(id);
    saveDraft(draftUser(), id, '');
  }
  function restoreParked() {
    const key = draftKey(chatId.value);
    const files = parked.get(key);
    if (!files || temporary.value) return;
    parked.delete(key);
    useAttachments().restorePending(files);
  }
  /** The server has the chat: what was typed since the send moves from the new chat to it. */
  function settled(id: string) {
    if (!unsent.delete(id)) return;
    if (temporary.value || chatId.value !== id) return;
    saveDraft(draftUser(), '', '');
    saveDraft(draftUser(), id, draft.value);
  }
  /** What did not go out returns to the box of the chat it was meant for, ahead of anything typed since. */
  function giveBack(m: Model, text: string, voice: boolean, files: Staged[] = []) {
    const key = draftKey(m.chat.id);
    if (model.value !== m && m.chat.id && gone.has(m.chat.id)) return;
    if (model.value === m || (!temporary.value && key === draftKey(chatId.value))) {
      draft.value = join(text, draft.value);
      if (voice) recoveredVoiceDraft = draft.value;
      if (files.length) useAttachments().restorePending(files);
      return;
    }
    saveDraft(draftUser(), key, join(text, loadDraft(draftUser(), key)));
    if (files.length) parked.set(key, [...files, ...(parked.get(key) || [])]);
  }

  const addError = (text: string) => modelError(model.value, text);
  const titleOf = (m: Model) => (m.chat.title === 'New chat' ? t('New chat') : m.chat.title);
  /** Why a message did not go out: in its chat, or, when that was left meanwhile, here with the chat's name. */
  function sendError(m: Model, error: string) {
    if (model.value === m || m.chat.id === chatId.value) addError(error);
    else if (!gone.has(m.chat.id || '')) addError(t('“{title}”: your message was not sent and is back in that chat\'s box. {error}', { title: titleOf(m), error }));
  }

  /* ---------- the address bar ---------- */

  // ?chat=<id> names the chat on screen, so a reload lands back in it -- and,
  // mid-turn, back in the run through the same rejoin a chat switch uses.
  function setUrl(id: string | null, mode: 'push' | 'replace') {
    const url = id ? `${location.pathname}?chat=${encodeURIComponent(id)}` : location.pathname;
    if (url === location.pathname + location.search) return;
    history[mode === 'push' ? 'pushState' : 'replaceState'](null, '', url);
  }

  /* ---------- following a run ---------- */

  /**
   * Folds a server event stream into `m`. Events are applied once per frame,
   * not per token: a fast stream would otherwise re-render the answer (and
   * re-parse its markdown) hundreds of times a second.
   * `next`: a queued follow-up started a new run; `lost`: see Outcome.
   */
  async function consume(res: Response, m: Model): Promise<Outcome> {
    m.nextRun = false;
    beginTurn(m);
    // Each event keeps its arrival time: a hidden tab applies them late, and
    // the activity's timings should say how long the work took, not when the
    // tab came back.
    const queue: [StreamEvent, number][] = [];
    let frame = 0;
    let timer = 0;
    let ended = false;
    let aborted = false;
    const flush = () => {
      frame = 0;
      timer = 0;
      for (const [ev, at] of queue.splice(0)) {
        applyEvent(m, ev, at);
        // Every stream opens with the chat's id, which the server owns: the
        // address takes it, and a chat new to the sidebar shows up there.
        if (ev.type === EVENT.CHAT && model.value === m) {
          // A temporary chat is not named in the address: a reload must not come back to a chat that is gone.
          if (!temporary.value) setUrl(ev.id, 'replace');
          // The same event comes again when the model has named a new chat: the sidebar row follows it.
          const row = useChats().chats.find((c) => c.id === ev.id);
          if (row) row.title = ev.title; else useChats().load();
        }
      }
    };
    try {
      for await (const ev of events(res)) {
        queue.push([ev, Date.now()]);
        if (ENDS_TURN.has(ev.type)) ended = true;
        // Animation frames stop in a hidden tab; a timer still runs there
        // (throttled to about once a second, which is plenty for nobody looking).
        if (frame || timer) continue;
        if (document.hidden) timer = window.setTimeout(flush, 250);
        else frame = requestAnimationFrame(flush);
      }
    } catch (err) {
      // Aborted on purpose by a navigation away: the run goes on server-side,
      // and reopening the chat picks it back up.
      aborted = err instanceof Error && err.name === 'AbortError';
    } finally {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      flush();
      // Whatever prose is still standing was the answer; the work folds behind it.
      finishTurn(m);
    }
    return { next: m.nextRun, lost: !ended && !aborted };
  }

  /** Cancels whatever stream read the view on screen owns. */
  function leaveView() {
    viewCtrl?.abort();
    viewCtrl = null;
    busy.value = false;
  }

  function cancelLoad() {
    loadCtrl?.abort();
    loadCtrl = null;
    loading.value = null;
  }

  /**
   * After a stream ends: follow the run a follow-up started, pick a lost one
   * back up, or take back what never went.
   */
  async function afterRun(outcome: Outcome | undefined, id: string | null) {
    if (!id || chatId.value !== id) return;
    if (outcome?.next) return rejoin(id);
    if (outcome?.lost) return recover(id);
    await reclaimQueue();
    await syncSeqs(id);
    return undefined;
  }

  /**
   * A view drawn from a live stream knows no stored seqs, and editing,
   * deleting or forking needs them. Fetched once the turn is over (just the
   * seqs, not the transcript); a view that disagrees with the store on how
   * many questions there are is redrawn from it instead.
   */
  async function syncSeqs(id: string) {
    const m = model.value;
    if (busy.value || m.chat.id !== id) return;
    let seqs: number[];
    try { seqs = (await api.get(`/api/chats/${encodeURIComponent(id)}/questions`)).seqs || []; } catch { return; }
    if (busy.value || model.value !== m) return;
    if (!adoptSeqs(m, seqs)) await openChat(id, { url: false, resume: true });
  }

  let recoveries = 0;
  /**
   * Picks a run back up after its stream was lost. The view already holds part
   * of the turn, and the server can only replay a run from its start, so the
   * chat is reloaded whole: the settled part from the store, the rest from the
   * run (or, if it finished meanwhile, all of it from the store). Spaced out,
   * so a proxy that drops every stream at once is not hammered.
   */
  async function recover(id: string) {
    const wait = Math.min(1000 * 2 ** recoveries++, 15000);
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (chatId.value !== id || busy.value || loading.value) return;
    await openChat(id, { url: false, resume: true });
  }

  /** Follows a turn already in flight, from the top of its event buffer. */
  async function rejoin(id: string) {
    const ctrl = new AbortController();
    viewCtrl = ctrl;
    busy.value = true;
    const m = model.value;
    let outcome: Outcome | undefined;
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(id)}/stream?from=0`, { signal: ctrl.signal });
      if (res.ok) outcome = await consume(res, m);
      if (outcome && !outcome.lost) recoveries = 0;
    } catch {
      // Navigating away aborts this on purpose; anything else means the
      // transcript is in the store and reopening picks it up.
    }
    // A later navigation already swapped in its own controller and reset
    // `busy` for its own view; stepping on either here would be wrong.
    if (viewCtrl === ctrl) {
      viewCtrl = null;
      busy.value = false;
      offerFocus();
      useChats().load();
      await afterRun(outcome, id);
    }
  }

  /* ---------- switching chats ---------- */

  /**
   * Deletes the temporary chat being left, with its files. The run is stopped first, since a turn in
   * flight would keep writing into it; a delete refused as busy is tried once more once it has wound down.
   */
  function discardTemporary(id: string, keepalive = false) {
    gone.add(id);
    // The page is going away mid-run: deleting its files is refused while the run lives, so only the chat goes.
    const files = useSession().can(FEATURE.ATTACHMENTS) && !(keepalive && busy.value) ? '?deleteFiles=true' : '';
    const url = `/api/chats/${encodeURIComponent(id)}${files}`;
    if (keepalive) { void fetch(url, { method: 'DELETE', keepalive: true }).catch(() => {}); return; }
    const attempt = () => api.del(url);
    void api.post(`/api/chats/${encodeURIComponent(id)}/stop`).catch(() => {})
      .then(attempt).catch(() => new Promise((r) => setTimeout(r, 2000)).then(attempt)).catch(() => {});
  }
  /** Leaves the temporary chat on screen, if it is one and it has been started. */
  function dropTemporary() {
    if (temporary.value && chatId.value) discardTemporary(chatId.value);
    temporary.value = false;
  }
  /** Switches a chat that has no message yet in or out of temporary mode. */
  function setTemporary(on: boolean) {
    if (chatId.value || !empty.value) return;
    temporary.value = on;
    // A temporary chat leaves nothing behind, its draft included.
    saveDraft(draftUser(), '', on ? '' : draft.value);
    focusTick.value++;
  }

  function newChat({ url = true, folder = null as string | null, temporary: asTemporary = false } = {}) {
    cancelLoad();
    leaveView();
    dropTemporary();
    temporary.value = asTemporary;
    model.value = createModel();
    restoreDraft();
    draftFolder.value = folder;
    useAttachments().reset();
    restoreParked();
    // Starting fresh is a clear signal that browsing is done; a lingering
    // search would still sit over the sidebar, and on a phone the drawer over
    // the composer.
    useChats().clearSearch();
    useUi().closeDrawer();
    if (url) setUrl(null, 'push');
    focusTick.value++;
  }

  /**
   * `resume`: the same chat reloaded in place to pick its run back up, so what
   * the person is doing around it (a search, staged files, the drawer) stays.
   */
  async function startChatPdfs(docs: Doc[]) {
    const pdfs = docs.filter(d => /\.pdf$/i.test(d.filename));
    if (!pdfs.length) return;
    try {
      const limits = await api.get<FileLimitsReply>('/api/files/limits');
      for (const doc of pdfs) {
        const detail = await api.get<{ fileId: string | null }>(`/api/documents/${encodeURIComponent(doc.id)}`);
        if (!detail.fileId) continue;
        const pages = await api.get<{ file: { pageCount: number | null } }>(`/api/files/${encodeURIComponent(detail.fileId)}/pages`);
        if (pages.file.pageCount === null) void useFileProcessing().start(detail.fileId, limits.pdfMaxPages);
      }
    } catch (err) { addError(t('PDF processing: {error}', { error: err instanceof Error ? err.message : t('Could not start') })); }
  }

  async function openChat(id: string, { url = 'push' as 'push' | 'replace' | false, resume = false } = {}) {
    cancelLoad();
    const ctrl = new AbortController();
    loadCtrl = ctrl;
    loading.value = id;
    // Typing can start before the chat has loaded (right after a reload): those words are meant for it.
    const boxWasEmpty = !draft.value;
    const leftKey = draftKey(chatId.value);
    const left = loadDraft(draftUser(), leftKey);
    let found;
    try {
      found = await api.get(`/api/chats/${encodeURIComponent(id)}`, { signal: ctrl.signal });
    } catch (err) {
      if (loadCtrl === ctrl) {
        loadCtrl = null;
        loading.value = null;
        if (err.name !== 'AbortError') {
          if (!chatId.value && !draft.value) restoreDraft();
          addError(t('Could not open chat ({error})', { error: err.message }));
          // A chat named in the address that no longer exists (or is not
          // yours) should not stay named there.
          if ((err as ApiError).status === 404) setUrl(chatId.value, 'replace');
        }
      }
      return;
    }
    if (loadCtrl !== ctrl) return;
    loadCtrl = null;
    loading.value = null;
    leaveView();
    gone.delete(found.id);
    const switched = found.id !== chatId.value;
    const early = switched && boxWasEmpty ? draft.value : '';
    if (early && !temporary.value) saveDraft(draftUser(), leftKey, left);
    if (switched) dropTemporary();
    temporary.value = Boolean(found.temporary);
    draftFolder.value = null;
    // Built outside reactivity, then swapped in whole: replaying a long chat
    // through a proxy would cost far more than the swap.
    const m = createModel({ id: found.id, title: found.title });
    // Mid-turn, the server hands back only the settled part of the transcript;
    // the rest arrives as events, exactly as it did for the tab that started it.
    replay(m, (found.messages || []) as StoredMessage[], found.documents || []);
    void startChatPdfs(found.documents || []);
    m.queue = found.queued || [];
    m.tasks = found.tasks || [];
    model.value = m;
    checkEdits();
    if (switched) { restoreDraft(); draft.value = join(draft.value, early); }
    // No images endpoint: every image rides on the user message that attached it.
    const images = (found.messages || [])
      .filter((msg: StoredMessage) => msg.role === 'user' && msg.images?.length)
      .flatMap((msg: StoredMessage) => msg.images as Img[]);
    if (resume) useAttachments().setChatFiles(found.documents || [], images);
    else {
      useAttachments().reset(found.documents || [], images);
      restoreParked();
      useChats().clearSearch();
      useUi().closeDrawer();
    }
    if (url) setUrl(found.id, url);
    if (found.running) rejoin(found.id);
    else reclaimQueue();
  }

  /**
   * Re-reads the open chat in place, for messages saved outside a run (live
   * voice): no loading state, and the draft and staged files stay.
   */
  async function refresh(id: string) {
    if (chatId.value !== id || busy.value || loading.value) return;
    const found = await api.get(`/api/chats/${encodeURIComponent(id)}`);
    if (chatId.value !== id || busy.value || loading.value) return;
    const m = createModel({ id: found.id, title: found.title });
    replay(m, (found.messages || []) as StoredMessage[], found.documents || []);
    m.queue = found.queued || [];
    m.tasks = found.tasks || [];
    model.value = m;
    checkEdits();
  }

  /* ---------- sending ---------- */

  async function delegate(id: string, callId: string, text: string): Promise<string | null> {
    if (busy.value || chatId.value !== id) return null;
    const m = model.value;
    busy.value = true;
    addUser(m, wrapVoiceRequest(text));
    const shown = m.items[m.items.length - 1];
    let accepted = false;
    let outcome: Outcome | undefined;
    try {
      const res = await fetch(`/api/chats/${encodeURIComponent(id)}/live-delegation`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, callId })
      });
      if (!res.ok) throw new Error(t('Could not start voice request.'));
      accepted = true;
      outcome = await consume(res, m);
      const turn = m.items.slice(m.items.indexOf(shown) + 1).filter(item => item.kind === 'turn').at(-1);
      if (outcome.lost || !turn || turn.kind !== 'turn' || turn.errors.length || !turn.answer.trim()) return null;
      return turn.answer;
    } catch {
      if (!accepted) { const at = m.items.indexOf(shown); if (at >= 0) m.items.splice(at, 1); }
      return null;
    } finally {
      if (model.value === m) { busy.value = false; void afterRun(outcome, id); }
      void useChats().load();
    }
  }

  /** `directImages` go with `directText` only, past whatever is staged in the box. */
  async function send(voiceTranscript = false, directText?: string, directImages: { filename?: string, mime: string, dataBase64: string }[] = []): Promise<boolean | undefined> {
    if (directText === undefined) voiceTranscript ||= isDictatedDraft(draft.value, recoveredVoiceDraft);
    // A dictated draft keeps its note on every path back into the composer, until someone edits it.
    if (voiceTranscript) recoveredVoiceDraft = draft.value;
    if (busy.value && directText !== undefined) {
      // A queued follow-up cannot carry pictures.
      if (directImages.length) return false;
      const result = await enqueue('followup', directText);
      if (result === 'ended') { busy.value = false; return send(false, directText); }
      return result === 'ok';
    }
    if (busy.value) {
      if (draft.value.trim() || useAttachments().pending.length) { await queueInput(useUi().busySend, voiceTranscript); return undefined; }
      await stop();
      return undefined;
    }
    const attachments = useAttachments();
    const text = (directText ?? draft.value).trim();
    const hasAttachments = directText === undefined && attachments.pending.length > 0;
    if (!text && !hasAttachments) return undefined;
    // A message must never go out without an attachment the person thinks is
    // on it: the model would act on the text alone.
    if (hasAttachments) {
      if (preparing.value) return undefined;
      const before = model.value;
      const originalDraft = draft.value;
      const pending = [...attachments.pending];
      preparingFor.value = before;
      try {
        const invalid = await attachments.invalid();
        if (model.value !== before || busy.value) return undefined;
        if (draft.value !== originalDraft || pending.length !== attachments.pending.length ||
            pending.some((file, i) => file !== attachments.pending[i])) {
          addError(t('The draft or attachments changed during preparation. Review and send again.'));
          return undefined;
        }
        if (invalid.length) {
          addError(t('remove {names} before sending', { names: invalid.map((a) => `"${stagedName(a)}"`).join(', ') }));
          return undefined;
        }
      } finally {
        if (preparingFor.value === before) preparingFor.value = null;
      }
    }
    if (directText === undefined) { draft.value = ''; recoveredVoiceDraft = null; }
    const m = model.value;
    // A question is going out: finished tasks are done with, as the server will agree.
    if (m.tasks) m.tasks = m.tasks.filter((t) => t.status !== 'completed');
    busy.value = true;
    const ctrl = new AbortController();
    viewCtrl = ctrl;
    // Assigned before any await, so the uploads and the /api/chat call that
    // follows land on the same not-yet-created chat.
    const chatWasStarted = Boolean(m.chat.id);
    const folder = chatWasStarted ? null : draftFolder.value;
    if (!m.chat.id) { m.chat.id = newId(); unsent.add(m.chat.id); }
    const id = m.chat.id;
    const asTemporary = temporary.value;
    const here = () => chatId.value === id;
    // The question shows at once. A document is read on the server before it
    // can go with the message, which can take a while, so its chip says it is
    // still uploading until then, rather than nothing showing at all.
    const staged = directText === undefined ? [...attachments.pending] : [];
    const message = text || (staged.some((s) => s.isImage) && !staged.some((s) => !s.isImage) ? IMAGE_ONLY : DOCUMENT_ONLY);
    addUser(m, message, null,
      staged.filter((s) => !s.isImage).map((s) => ({ id: `${UPLOADING}${s.key}`, filename: stagedName(s), char_len: 0 })),
      [...directImages, ...staged.flatMap((s) => (s.isImage && s.normalized ? [{ filename: s.file?.name, mime: s.normalized.mime, dataBase64: s.normalized.data }] : []))]);
    const shown = m.items[m.items.length - 1];
    const takeBack = () => { const at = m.items.indexOf(shown); if (at >= 0) m.items.splice(at, 1); };

    const { docs, images, failed } = directText === undefined ? await attachments.commit(id, (error) => sendError(m, error), 'compose', { here }) : { docs: [], images: directImages, failed: [] };
    // Deleted during the upload, which made the chat again: a temporary one must leave nothing behind.
    if (gone.has(id)) { if (asTemporary) discardTemporary(id); return undefined; }
    if (directImages.length && here()) attachments.chatImages.push(...directImages.map((i) => ({ filename: i.filename, mime: i.mime, data: i.dataBase64 })));
    if (failed.length || (!text && !docs.length && !images.length)) {
      takeBack();
      if (failed.length) giveBack(m, text, voiceTranscript, here() ? [] : staged);
      if (viewCtrl === ctrl) { viewCtrl = null; busy.value = false; }
      return undefined;
    }
    if (shown.kind === 'user') { shown.docs = docs; shown.images = images; }

    let outcome: Outcome | undefined;
    let accepted = false;
    // Leaving the chat stops the reading, never the sending: a message on its way still goes.
    const post = new AbortController();
    try {
      // Only the new turn goes up. The server replays the rest from its own
      // copy, so a page-sized tool result crosses the wire once, not every turn.
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chatId: id, message, documentIds: docs.map((d) => d.id), images, thinking: useSession().thinkingPick, ...(folder ? { folder } : {}), ...(asTemporary && !chatWasStarted ? { temporary: true } : {}), ...(voiceTranscript ? { voiceTranscript: true } : {}) }),
        signal: post.signal
      });
      if (!res.ok) {
        const out = await res.json().catch(() => ({}));
        throw new Error(out.error ? t(String(out.error)) : t('status {status}', { status: res.status }));
      }
      accepted = true;
      settled(id);
      void saveChatOriginals(id, staged, addError);
      void startChatPdfs(docs);
      if (ctrl.signal.aborted) {
        post.abort();
        void useChats().load();
        if (gone.has(id)) { if (asTemporary) discardTemporary(id); }
        // Back in the chat already, on a view from before the message went.
        else if (here() && !busy.value && !loading.value) void openChat(id, { url: false, resume: true });
        return true;
      }
      ctrl.signal.addEventListener('abort', () => post.abort());
      outcome = await consume(res, m);
      if (!outcome.lost) recoveries = 0;
      useChats().load();
    } catch (err) {
      if (err.name !== 'AbortError') {
        // Nothing was sent: the question goes back where it was written, with its files, ready to try again.
        if (!accepted) {
          takeBack();
          if (directText === undefined) giveBack(m, text, voiceTranscript, staged);
        }
        if (directText === undefined) sendError(m, err.message);
        else modelError(m, err.message);
      }
    } finally {
      if (viewCtrl === ctrl) {
        viewCtrl = null;
        busy.value = false;
        offerFocus();
        afterRun(outcome, id);
      }
    }
    return accepted;
  }

  /** Closing the tab no longer stops a turn, so there has to be a way to actually mean it. */
  async function stop() {
    if (!chatId.value) return;
    try { await api.post(`/api/chats/${chatId.value}/stop`); } catch (err) { addError(t("couldn't stop: {error}", { error: err.message })); }
  }

  /* ---------- queued and held input ---------- */

  /** Sends what is typed and staged into the running turn instead of starting a new one. */
  async function queueInput(kind: BusySend, voiceTranscript = false) {
    if (voiceTranscript) recoveredVoiceDraft = draft.value;
    const m = model.value;
    const id = chatId.value;
    const attachments = useAttachments();
    if (!id || preparing.value) return;
    let docs: Doc[] = [];
    let images: Img[] = [];
    let staged: Staged[] = [];
    let text = draft.value.trim();
    if (attachments.pending.length) {
      preparingFor.value = m;
      try {
        const invalid = await attachments.invalid();
        // Gone to another chat meanwhile: the text waits in this one's draft.
        if (chatId.value !== id) return;
        if (invalid.length) { addError(t('remove {names} before sending', { names: invalid.map((a) => `"${stagedName(a)}"`).join(', ') })); return; }
        text = draft.value.trim();
        staged = [...attachments.pending];
        // Cleared before the upload, so what is typed during it stays in the box.
        draft.value = '';
        recoveredVoiceDraft = null;
        const here = () => chatId.value === id;
        const committed = await attachments.commit(id, (error) => sendError(m, error), 'compose', { here });
        if (committed.failed.length) { giveBack(m, text, voiceTranscript, here() ? [] : staged); return; }
        docs = committed.docs;
        images = committed.images;
      } finally { if (preparingFor.value === m) preparingFor.value = null; }
    } else {
      draft.value = '';
      recoveredVoiceDraft = null;
    }
    if (!text && !docs.length && !images.length) return;
    const message = text || (docs.length ? DOCUMENT_ONLY : IMAGE_ONLY);
    const queued = await enqueue(kind, message, voiceTranscript, docs, images, m);
    if (queued === 'ok') { void saveChatOriginals(id, staged, addError); void startChatPdfs(docs); return; }
    giveBack(m, text, voiceTranscript, staged);
    if (chatId.value !== id) { if (queued === 'ended') sendError(m, t('The answer had already ended.')); return; }
    if (queued === 'ended') { busy.value = false; await send(voiceTranscript); }
  }

  /**
   * Queues `text` on the running turn. False when there is no run to take it.
   * One request at a time, in the order typed: the server queues by arrival,
   * and lines sent quickly in parallel can arrive in any order.
   */
  let enqueuing: Promise<unknown> = Promise.resolve();
  function enqueue(kind: string, text: string, voiceTranscript = false, docs: Doc[] = [], images: Img[] = [], m = model.value): Promise<'ok' | 'ended' | 'error'> {
    const done = enqueuing.then(() => postQueued(m, kind, text, voiceTranscript, docs, images));
    enqueuing = done.catch(() => {});
    return done;
  }
  async function postQueued(m: Model, kind: string, text: string, voiceTranscript: boolean, docs: Doc[], images: Img[]): Promise<'ok' | 'ended' | 'error'> {
    try {
      const out = await api.post(`/api/chats/${m.chat.id}/queue`, { id: newId(), kind, message: text, ...(voiceTranscript ? { voiceTranscript: true } : {}), ...(docs.length ? { documentIds: docs.map((d) => d.id) } : {}), ...(images.length ? { images } : {}) });
      m.queue = out.items;
    } catch (err) {
      if (err.status === 409) return 'ended';
      sendError(m, err.message);
      return 'error';
    }
    return 'ok';
  }

  async function removeQueued(item: QueueItem) {
    // 409: already delivered; the transcript shows it, and the next queue event redraws the list.
    try { await api.del(`/api/chats/${chatId.value}/queue/${encodeURIComponent(item.id)}`); } catch (err) {
      if (err.status !== 409) addError(t("couldn't remove queued message: {error}", { error: err.message }));
    }
  }

  /**
   * A run that was stopped (or failed, or a server that restarted) delivers
   * nothing it had queued. Rather than send it anyway or drop it, it goes back
   * into the composer, to be sent or edited by hand.
   */
  async function reclaimQueue() {
    const m = model.value;
    const items = m.queue;
    if (!items.length || !m.chat.id) return;
    const attachments = useAttachments();
    const recoverable = items.filter((item) => (item.documentIds || []).every((id) => attachments.chatDocuments.some((doc) => doc.id === id)) && (item.images || []).every((image) => Boolean(image.dataBase64)));
    if (recoverable.length !== items.length) addError(t('Some queued attachments could not be restored; their messages remain queued.'));
    for (const item of recoverable) {
      for (const id of item.documentIds || []) {
        const doc = attachments.chatDocuments.find((candidate) => candidate.id === id);
        if (doc) attachments.stageExisting(doc);
      }
      attachments.restoreImages(item.images || []);
    }
    draft.value = join(...recoverable.map((i) => (isAttachmentOnly(i.content) ? '' : i.content)), draft.value);
    recoveredVoiceDraft = recoverable.some((item) => item.voiceTranscript) ? draft.value : null;
    m.queue = items.filter((item) => !recoverable.includes(item));
    await Promise.all(recoverable.map((i) => api.del(`/api/chats/${m.chat.id}/queue/${encodeURIComponent(i.id)}`).catch(() => {})));
  }

  /** Alt+Enter while a turn runs: parks what is typed until its send is clicked. */
  function holdInput() {
    const text = draft.value.trim();
    const id = chatId.value;
    if (!text || !id) return;
    draft.value = '';
    held.set(id, [...(held.get(id) || []), { id: newId(), content: text }]);
  }

  function dropHeld(item: Held) {
    const id = chatId.value;
    if (id) held.set(id, (held.get(id) || []).filter((i) => i.id !== item.id));
  }

  /** A held follow-up, confirmed: into the running turn, or as the next message. */
  function sendHeld(item: Held) {
    if (busy.value) {
      const m = model.value;
      dropHeld(item);
      void enqueue(useUi().busySend, item.content).then((queued) => {
        if (queued === 'ok') return;
        giveBack(m, item.content, false);
        if (queued === 'ended' && model.value === m) { busy.value = false; void send(); }
      });
      return;
    }
    dropHeld(item);
    draft.value = join(item.content, draft.value.trim());
    send();
  }

  /* ---------- answering the run ---------- */

  async function approve(callId: string, decision: 'allow' | 'always' | 'deny') {
    await api.post(`/api/chats/${chatId.value}/approve`, { id: callId, decision }).catch(unless409);
  }

  async function answer(qid: string, body: { answer: string } | { skip: true }) {
    await api.post(`/api/chats/${chatId.value}/answer`, { id: qid, ...body }).catch(unless409);
  }

  /**
   * Rewinds the conversation to a question and runs it forward again.
   * Everything after it is gone; reopening the chat redraws what is left and
   * rejoins the run now producing the rest, as a reload mid-turn would.
   */
  async function rewind(id: string, seq: number, payload: Record<string, unknown>) {
    await api.post(`/api/chats/${encodeURIComponent(id)}/edit`, { ...payload, thinking: useSession().thinkingPick });
    dropEdits(id, seq);
    if (!onScreen(id)) { void useChats().load(); return; }
    await openChat(id, { url: false });
    landTick.value++;
  }
  /** The chat is the one shown, and no other is being opened over it. */
  const onScreen = (id: string) => chatId.value === id && (!loading.value || loading.value === id);

  /* ---------- changing the history: asked, confirmed, then done ---------- */

  /**
   * The question being edited in place: one at a time, as they share one staging lane. Kept here rather than
   * in the message, so a chat redrawn in the background, or left and opened again, still has it.
   */
  const questionEdit = ref<QuestionEdit | null>(null);
  const answerEdit = ref<AnswerEdit | null>(null);
  /** The item id of the question being edited in the chat on screen. */
  const editing = computed(() => {
    const e = questionEdit.value;
    if (!e || e.chatId !== chatId.value) return null;
    return model.value.items.find((it) => it.kind === 'user' && it.seq === e.seq)?.id ?? null;
  });
  function beginEdit(edit: Omit<QuestionEdit, 'chatId'> | null) {
    questionEdit.value = edit && chatId.value ? { ...edit, chatId: chatId.value } : null;
    useAttachments().clearEdit();
  }
  function beginAnswerEdit(edit: Omit<AnswerEdit, 'chatId'> | null) {
    answerEdit.value = edit && chatId.value ? { ...edit, chatId: chatId.value } : null;
  }
  /** Ends the edits of what a change to the history replaced or removed: a later question can be given the same seq. */
  function dropEdits(id: string, from: number) {
    if (questionEdit.value?.chatId === id && questionEdit.value.seq >= from) beginEdit(null);
    if (answerEdit.value?.chatId === id && answerEdit.value.seq >= from) beginAnswerEdit(null);
  }
  /** After a redraw: an edit whose question is no longer in the chat ends. */
  function checkEdits() {
    const here = (e: { chatId: string, seq: number }) => e.chatId !== chatId.value || model.value.items.some((it) => 'seq' in it && it.seq === e.seq);
    if (questionEdit.value && !here(questionEdit.value)) beginEdit(null);
    if (answerEdit.value && !here(answerEdit.value)) beginAnswerEdit(null);
  }

  /** The change the confirmation dialog is showing, if any. */
  const action = ref<HistoryAction | null>(null);
  let settle: ((done: boolean) => void) | null = null;
  /** The chat a confirmed change is being saved in. */
  const applying = ref<string | null>(null);

  /** Shows the dialog for a change; true once it is saved, false if the person backed out or it failed. */
  function askAction(a: HistoryAction): Promise<boolean> {
    if (busy.value || !chatId.value || applying.value === chatId.value) return Promise.resolve(false);
    settle?.(false);
    action.value = a;
    return new Promise((resolve) => { settle = resolve; });
  }

  function cancelAction() {
    action.value = null;
    settle?.(false);
    settle = null;
  }

  async function confirmAction({ withFiles = false } = {}) {
    const a = action.value;
    const id = chatId.value;
    const done = settle;
    action.value = null;
    settle = null;
    if (!a || !id || busy.value) { done?.(false); return; }
    const title = titleOf(model.value);
    const report = (error: string) => {
      if (chatId.value === id) addError(error);
      else if (!gone.has(id)) addError(t('“{title}”: the change was not saved. {error}', { title, error }));
    };
    applying.value = id;
    let ok = false;
    try { ok = await applyAction(a, id, withFiles, report); } catch (err) { report(err.message); } finally {
      if (applying.value === id) applying.value = null;
      done?.(ok);
    }
  }

  /** Makes a confirmed change in chat `id`, which may no longer be the one on screen by the time it is saved. */
  async function applyAction(a: HistoryAction, id: string, withFiles: boolean, report: (error: string) => void): Promise<boolean> {
    const base = `/api/chats/${encodeURIComponent(id)}/questions/${a.seq}`;
    if (a.kind === 'edit-question') {
      // Files added while editing are uploaded only now, the edit being certain.
      const attachments = useAttachments();
      const edit = questionEdit.value;
      const keep = () => questionEdit.value === edit;
      const asTemporary = temporary.value;
      const staged = [...attachments.editing];
      const added = await attachments.commit(id, report, 'edit', { here: () => chatId.value === id, keep });
      if (gone.has(id)) { if (asTemporary) discardTemporary(id); return false; }
      if (added.failed.length) return false;
      const payload = a.payload as { documentIds?: string[], images?: unknown[] };
      try {
        await rewind(id, a.seq, {
          ...a.payload,
          documentIds: [...(payload.documentIds || []), ...added.docs.map((d) => d.id)],
          images: [...(payload.images || []), ...added.images.map((i) => ({ mime: i.mime, data: i.dataBase64 }))]
        });
      } catch (err) {
        if (keep()) attachments.restoreEdit(staged);
        throw err;
      }
      void saveChatOriginals(id, staged, addError);
      return true;
    }
    if (a.kind === 'retry') { await rewind(id, a.seq, a.payload); return true; }
    if (a.kind === 'fork') {
      const out = await api.post(`${base}/fork`, { at: a.at, withFiles });
      await useChats().load();
      await openChat(out.chat.id);
      return true;
    }
    if (a.kind === 'edit-answer') {
      await api.patch(`${base}/answer`, { content: a.content });
      if (answerEdit.value?.chatId === id && answerEdit.value.seq === a.seq) beginAnswerEdit(null);
    } else {
      await api.del(a.kind === 'delete-question' ? base : `${base}/answer`);
      dropEdits(id, a.seq);
    }
    if (onScreen(id)) await openChat(id, { url: false, resume: true });
    void useChats().load();
    return true;
  }

  /* ---------- wiring ---------- */

  function init() {
    // An automation's result counts as seen once its chat is on screen, with
    // the tab in view and nothing still running into it -- whichever of those
    // comes last (opening it, coming back to the tab, the run ending).
    const chats = useChats();
    const visible = ref(!document.hidden);
    addEventListener('visibilitychange', () => {
      visible.value = !document.hidden;
      // Back on the tab: whatever ran meanwhile shows at once, not at the next poll.
      if (visible.value) chats.load();
    });
    watch(() => {
      const id = chatId.value;
      const unread = Boolean(id && chats.chats.some((c) => c.id === id && c.unread));
      return [id, unread && visible.value && !busy.value && !loading.value] as const;
    }, ([id, seen], [before]) => {
      if (!id || !seen) return;
      chats.markRead(id);
      // Marked while already on screen: the run happened behind this view
      // (between polls), so the transcript is reloaded to show it.
      if (id === before) openChat(id, { url: false, resume: true });
    });

    // A run is the server's, so the dot in the sidebar can change without this
    // tab doing anything: polled often while something runs, and now and then
    // otherwise, since an automation starts (and leaves a result) on its own.
    let idlePolls = 0;
    setInterval(async () => {
      const watching = busy.value || chats.chats.some((c) => c.running);
      if (!watching && (document.hidden || ++idlePolls < 8)) return;
      idlePolls = 0;
      await chats.load();
      const id = chatId.value;
      // Running, but this view is not following it: a turn started elsewhere
      // (an automation, another tab), or a stream that ended without saying
      // so. Reloaded rather than rejoined, as the view may hold part of it.
      if (!busy.value && !loading.value && id && chats.chats.some((c) => c.id === id && c.running)) openChat(id, { url: false, resume: true });
    }, 4000);
    // A closed tab ends a temporary chat; a page kept for the back button (persisted) is still alive.
    addEventListener('pagehide', (e) => { if (!e.persisted && temporary.value && chatId.value) discardTemporary(chatId.value, true); });
    // The next person on this browser must not find this one's unsent words.
    addEventListener('tinywebui:logout', () => { clearDrafts(draftUser()); parked.clear(); beginEdit(null); beginAnswerEdit(null); });
    addEventListener('popstate', () => {
      const id = new URLSearchParams(location.search).get('chat');
      if (id && id !== chatId.value) openChat(id, { url: false });
      else if (!id && chatId.value) newChat({ url: false });
    });
  }

  /** The chat named in the address, else a fresh one. */
  function start() {
    const id = new URLSearchParams(location.search).get('chat');
    if (id) openChat(id, { url: false });
    else newChat({ url: false });
  }

  return {
    model, busy, preparing, loading, draft, draftFolder, temporary, focusTick, landTick, chatId, empty, heldHere,
    addError, forgetDraft, giveBack, newChat, setTemporary, discardTemporary, refresh, openChat, send, delegate, stop, queueInput, holdInput, dropHeld, sendHeld, removeQueued,
    approve, answer, init, start,
    action, askAction, cancelAction, confirmAction, applying, editing, questionEdit, beginEdit, answerEdit, beginAnswerEdit
  };
});
