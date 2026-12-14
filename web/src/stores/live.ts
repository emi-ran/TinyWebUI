import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { api, type ApiError } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import { createLiveConnection, type LiveEvent } from '../core/live_connection.ts';
import { useChat } from './chat.ts';
import { useChats } from './chats.ts';

type State = 'connecting' | 'listening' | 'speaking' | 'muted' | 'ending';
type Role = 'user' | 'assistant';
/** A sentence as it is being said, drawn under the transcript until the chat itself has it. */
export type LiveLine = { id: number; chat: string; role: Role; text: string; done: boolean };
export const useLive = defineStore('live', () => {
  const active = ref(false), state = ref<State>('connecting'), error = ref(''), remaining = ref(300), muted = ref(false);
  const chat = useChat();
  let connection: ReturnType<typeof createLiveConnection> | null = null;
  let generation = 0, target: string | null = null, timer = 0, expiresAt = 0, speakingTurn = false, lastOutput = 0;
  let callId: string | null = null;
  let saving: Promise<void> = Promise.resolve(), closing: Promise<void> = Promise.resolve();
  let delegations: Promise<void> = Promise.resolve(), releaseSaves: (() => void) | null = null;
  let savesHeld: Promise<void> = Promise.resolve();
  const heard = ref<LiveLine[]>([]);
  let lineId = 0;
  const lines = computed(() => heard.value.filter((line) => line.chat === chat.chatId));
  // A chat with only a sentence in progress is already a conversation on screen.
  const blank = computed(() => chat.empty && !lines.value.length);
  const openLine = (role: Role) => heard.value.find((line) => line.role === role && !line.done);
  const drop = (id?: number) => { heard.value = heard.value.filter((line) => line.id !== id); };
  function hear(role: Role, delta: string) {
    const line = openLine(role);
    if (line) line.text += delta;
    else if (target && delta.trim()) heard.value.push({ id: ++lineId, chat: target, role, text: delta, done: false });
  }
  /** The finished sentence replaces what was heard in pieces. */
  function settle(role: Role, text: string) {
    const line = openLine(role);
    if (line) { line.done = true; line.text = text; }
    void save(role, text, false, line?.id);
  }
  const status = computed(() => error.value || (state.value === 'connecting' ? t('Connecting…') : state.value === 'ending' ? t('Ending…') : muted.value ? t('Mic off') : state.value === 'speaking' ? t('Speaking') : t('Listening')));
  const levels = () => connection?.levels() || { input: 0, output: 0 };

  // Ending never waits on the server: stop() lets go of the mic and the peer before
  // it first waits, and a hang-up that fails there must not hold the box open.
  function end(keepalive = false, keepError = false) {
    generation++; clearInterval(timer); timer = 0;
    state.value = 'ending';
    // What was on screen mid-sentence is kept. Not when the page or the session is going away.
    if (!keepalive) for (const line of heard.value.filter((line) => !line.done)) settle(line.role, line.text);
    else heard.value = [];
    const old = connection; connection = null;
    callId = null;
    if (old) closing = old.stop(keepalive).catch(() => {});
    if (!keepError) { active.value = false; error.value = ''; target = null; }
  }
  function fail(message: string) {
    error.value = message; active.value = true;
    end(false, true);
    // A failed call's picture comes to rest.
    state.value = 'muted';
  }
  function save(role: Role, text: string, typed = false, line?: number) {
    const id = target;
    if (!id || !text.trim()) { drop(line); return Promise.resolve(); }
    saving = saving.then(async () => {
      await savesHeld;
      for (;;) {
        try { await api.post(`/api/chats/${encodeURIComponent(id)}/live-transcript`, { role, text, typed }); break; }
        catch (err) { if ((err as ApiError).status !== 409) throw err; await new Promise(resolve => setTimeout(resolve, 500)); }
      }
      await chat.refresh(id);
      void useChats().load();
    }).catch((err: ApiError) => {
      // A chat deleted mid-sentence has nowhere to keep it, and that is no fault of the call.
      if (err.status !== 404) fail(t('Could not save voice transcript: {error}', { error: err.message }));
    }).then(() => drop(line));
    return saving;
  }
  function delegate(itemId: string, text: string, call: ReturnType<typeof createLiveConnection>, id: string, currentCallId: string) {
    delegations = delegations.then(async () => {
      const until = Date.now() + 1500;
      while (openLine('user') && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50));
      await saving;
      savesHeld = new Promise<void>(resolve => { releaseSaves = resolve; });
      let result: string | null = null;
      try { result = text.trim() ? await chat.delegate(id, currentCallId, text) : null; }
      finally { releaseSaves?.(); releaseSaves = null; savesHeld = Promise.resolve(); }
      if (connection === call) {
        try { call.sendDelegation(itemId, result || 'Sorry, I could not complete that request.'); } catch { /* call ended */ }
      }
    }).catch(() => {});
  }
  async function start(id = chat.chatId) {
    if (active.value && !error.value) return;
    end();
    const token = ++generation;
    target = id; active.value = true; error.value = ''; muted.value = false; remaining.value = 300; state.value = 'connecting'; speakingTurn = false; lastOutput = 0;
    // A new chat is not open yet: its events wait, so their order holds.
    const buffered: LiveEvent[] = [];
    let ready = Boolean(id);
    const handle = (event: LiveEvent) => {
      if (token !== generation) return;
      if (!ready) { buffered.push(event); return; }
      if (event.type === 'session.closed') { end(); return; }
      if (event.type === 'error') { fail(t('Voice provider reported an error.')); return; }
      if (event.type === 'delegation.created' && typeof event.item?.id === 'string' && target && connection && callId) {
        const text = Array.isArray(event.item.content) ? event.item.content.map(part => typeof part?.text === 'string' ? part.text : '').join('\n') : '';
        delegate(event.item.id, text, connection, target, callId);
      }
      if (event.type === 'output_transcript.added' || (event.type === 'turn.delta' && event.turn?.role === 'assistant') || (event.type === 'turn.created' && event.turn?.role === 'assistant')) { speakingTurn = true; state.value = 'speaking'; }
      const speaker = event.type === 'input_transcript.added' ? 'user' : event.type === 'output_transcript.added' ? 'assistant' : null;
      if (speaker && typeof event.item?.text === 'string') hear(speaker, event.item.text);
      if (event.type === 'turn.done') {
        const turn = event.turn;
        if (turn?.role === 'user' || turn?.role === 'assistant') settle(turn.role, typeof turn.transcript === 'string' ? turn.transcript : '');
        if (turn?.role === 'assistant') speakingTurn = false;
      }
      if (event.type === 'session.started' && state.value === 'connecting') state.value = muted.value ? 'muted' : 'listening';
    };
    // The server allows one call at a time, so the last one's hang-up goes first.
    await closing;
    if (token !== generation) return;
    const current = createLiveConnection(handle, () => { if (token === generation) fail(t('Voice connection failed.')); });
    connection = current;
    try {
      const result = await current.start(id);
      if (token !== generation) { await current.stop(); return; }
      target = result.chatId; callId = result.id; expiresAt = result.expiresAt;
      if (chat.chatId !== target) await chat.openChat(target, { url: 'replace' });
      if (token !== generation) return;
      void useChats().load();
      ready = true;
      for (const event of buffered) handle(event);
      if (state.value === 'connecting') state.value = 'listening';
      timer = window.setInterval(() => {
        remaining.value = Math.max(0, Math.ceil(expiresAt - Date.now() / 1000));
        if (current.levels().output > .008) lastOutput = Date.now();
        state.value = speakingTurn || Date.now() - lastOutput < 500 ? 'speaking' : muted.value ? 'muted' : 'listening';
        if (!remaining.value) end();
      }, 250);
    } catch (err) {
      if (token !== generation) return;
      const failure = err as ApiError;
      const message = failure.name === 'NotAllowedError' ? t('Microphone permission was denied.') : failure.status === 403 ? t('Live voice is unavailable for this account.') : failure.status === 429 ? t('A voice conversation is already active or the provider is busy.') : failure.status === 502 ? t('Voice provider is unavailable.') : failure.message || t('Could not connect to voice.');
      fail(message);
    }
  }
  async function sendText() {
    const text = chat.draft.trim();
    if (!text || !connection || error.value) return;
    try { connection.sendText(text); chat.draft = ''; await save('user', text, true); }
    catch (err) { fail(err instanceof Error ? err.message : t('Could not send text.')); }
  }
  async function renew() { const id = target; const token = generation; await saving; if (token !== generation) return; end(); await start(id); }
  function toggleMute() { muted.value = !muted.value; connection?.mute(muted.value); state.value = muted.value ? 'muted' : 'listening'; }
  function init() {
    watch(() => chat.chatId, (id) => { if (active.value && id !== target) end(); });
    addEventListener('pagehide', () => end(true));
    addEventListener('tinywebui:logout', () => end(true));
  }
  return { active, state, error, remaining, muted, status, lines, blank, levels, start, end, sendText, renew, toggleMute, init };
});
