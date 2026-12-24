/**
 * Deep Research state for the open chat: composer mode, triage, plans,
 * running jobs (with SSE reconnect across reloads), reports, and the
 * right-side / full-screen inspection panel.
 */
import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { api } from '../core/api.ts';
import { t } from '../i18n/i18n.ts';
import { events } from '../core/sse.ts';
import { isActiveStatus, isPlanRevisionLimitError, isQuotaError } from '../core/research.ts';
import { FEATURE } from '../../../shared/features.ts';
import type {
  ResearchList,
  ResearchMode,
  ResearchProgress,
  ResearchReply,
  ResearchRun,
  ResearchTriage
} from '../../../shared/research.ts';
import { useSession } from './session.ts';
import { useChat } from './chat.ts';
import { useChats } from './chats.ts';
import { useViewer } from './viewer.ts';

export type ResearchTab = 'progress' | 'report';
export type PendingTriage = { question: string; mode: ResearchMode };

const enc = encodeURIComponent;

export const useResearch = defineStore('research', () => {
  const session = useSession();
  const chat = useChat();
  const chats = useChats();
  const viewer = useViewer();

  const enabled = ref(false);
  const mode = ref<ResearchMode>('standard');
  const runs = ref<ResearchRun[]>([]);
  const activeRunId = ref<string | null>(null);
  const panelTab = ref<ResearchTab>('progress');
  const docked = ref(true);

  const triage = ref<PendingTriage | null>(null);
  const editingRunId = ref<string | null>(null);
  const followUpRunId = ref<string | null>(null);
  // Per-chat dismissed follow-up key (`runId:reportVersion`): stays in normal chat until another report completes.
  const dismissedFollowUp = new Map<string, string>();
  const submitting = ref(false);
  const busyRunIds = ref<Record<string, boolean>>({});
  const error = ref<string | null>(null);
  const quotaError = ref<string | null>(null);

  // Live clock for active elapsed counters; runs only while at least one run is active.
  const now = ref(Date.now());
  const syncedAt = new Map<string, number>();
  let clockTimer = 0;

  // Per-run SSE controllers and throttled refresh timers.
  const streams = new Map<string, AbortController>();
  const reconnectTimers = new Map<string, number>();
  const refreshTimers = new Map<string, number>();
  let loadSeq = 0;
  let adoptedChatId: string | null = null;
  let initialized = false;

  const available = computed(() => session.can(FEATURE.DEEP_RESEARCH));
  const allowDeep = computed(() => session.researchAllowDeep);
  const activeRun = computed(() => runs.value.find((r) => r.id === activeRunId.value) ?? null);
  const followUpRun = computed(() => runs.value.find((r) => r.id === followUpRunId.value) ?? null);
  const hasActiveRun = computed(() => runs.value.some((r) => isActiveStatus(r.status)));
  const hasContent = computed(() => runs.value.length > 0 || Boolean(triage.value) || Boolean(quotaError.value));

  watch(allowDeep, (ok) => { if (!ok && mode.value === 'deep') mode.value = 'standard'; }, { immediate: true });

  function updateClock() {
    if (hasActiveRun.value && !clockTimer) {
      now.value = Date.now();
      clockTimer = window.setInterval(() => { now.value = Date.now(); }, 1000);
    } else if (!hasActiveRun.value && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = 0;
    }
  }
  watch(hasActiveRun, updateClock, { immediate: true });

  function elapsedMs(run: ResearchRun): number {
    if (!isActiveStatus(run.status)) return run.counters.elapsedMs;
    const at = syncedAt.get(run.id);
    if (!at) return run.counters.elapsedMs;
    return run.counters.elapsedMs + Math.max(0, now.value - at);
  }

  function setRunBusy(id: string, on: boolean) {
    if (on) busyRunIds.value = { ...busyRunIds.value, [id]: true };
    else {
      const next = { ...busyRunIds.value };
      delete next[id];
      busyRunIds.value = next;
    }
  }

  function clearErrors() {
    error.value = null;
    quotaError.value = null;
  }

  function handleError(err: unknown) {
    const msg = err instanceof Error ? err.message : String(err ?? t('Request failed'));
    if (isQuotaError(err)) {
      quotaError.value = msg || t('Daily Deep Research limit reached.');
      error.value = null;
    } else {
      error.value = msg;
    }
  }

  function stopStream(id: string) {
    streams.get(id)?.abort();
    streams.delete(id);
    const rt = reconnectTimers.get(id);
    if (rt) { clearTimeout(rt); reconnectTimers.delete(id); }
    const ft = refreshTimers.get(id);
    if (ft) { clearTimeout(ft); refreshTimers.delete(id); }
  }

  function stopAllStreams() {
    for (const id of [...streams.keys()]) stopStream(id);
    for (const id of [...reconnectTimers.keys()]) stopStream(id);
    for (const id of [...refreshTimers.keys()]) stopStream(id);
  }

  function reportKey(run: ResearchRun): string | null {
    const rep = run.reports.at(-1);
    return rep ? `${run.id}:${rep.version}` : null;
  }

  function maybeDefaultFollowUp(run: ResearchRun) {
    if (run.status !== 'completed' || !run.reports.length) return;
    if (editingRunId.value || enabled.value) return;
    const latest = runs.value.at(-1);
    if (!latest || latest.id !== run.id) return;
    const key = reportKey(run);
    if (!key || dismissedFollowUp.get(run.chatId) === key) return;
    followUpRunId.value = run.id;
  }

  function upsertRun(run: ResearchRun) {
    syncedAt.set(run.id, Date.now());
    const idx = runs.value.findIndex((r) => r.id === run.id);
    const prev = idx >= 0 ? runs.value[idx] : null;
    if (idx >= 0) runs.value.splice(idx, 1, run);
    else runs.value.push(run);

    // If the currently viewed run just finished with a report, switch to the report tab.
    if (activeRunId.value === run.id && prev && isActiveStatus(prev.status) && !isActiveStatus(run.status) && run.reports.length > 0) {
      panelTab.value = 'report';
    }
    if (isActiveStatus(run.status)) {
      if (followUpRunId.value === run.id) followUpRunId.value = null;
      follow(run.id);
    } else {
      stopStream(run.id);
      maybeDefaultFollowUp(run);
    }
  }

  function applyProgress(runId: string, ev: ResearchProgress) {
    const run = runs.value.find((r) => r.id === runId);
    if (!run) return;
    run.status = ev.status;
    if (ev.counters) run.counters = ev.counters;
    syncedAt.set(runId, Date.now());
    if (!run.events.some((e) => e.seq === ev.seq)) {
      run.events.push(ev);
    }
    // Pull updated tasks/sources/evidence at most every 3s while researching so
    // the progress panel reflects newly visited sites and sub-questions live.
    if (ev.step === 'search' || ev.step === 'read' || ev.step === 'evidence' || ev.step === 'status') {
      scheduleRefresh(runId);
    }
  }

  function scheduleRefresh(runId: string) {
    if (refreshTimers.has(runId)) return;
    const timer = window.setTimeout(() => {
      refreshTimers.delete(runId);
      void refreshRun(runId);
    }, 3000);
    refreshTimers.set(runId, timer);
  }

  async function refreshRun(runId: string): Promise<ResearchRun | null> {
    try {
      const { run } = await api.get<ResearchReply>(`/api/research/${enc(runId)}`);
      // Guard against stale replies after switching chats.
      if (chat.chatId && run.chatId !== chat.chatId) return null;
      upsertRun(run);
      return run;
    } catch {
      return null;
    }
  }

  function follow(runId: string) {
    if (streams.has(runId)) return;
    const run = runs.value.find((r) => r.id === runId);
    if (!run || !isActiveStatus(run.status)) return;

    const ctrl = new AbortController();
    streams.set(runId, ctrl);
    const fromSeq = run.events.reduce((max, e) => Math.max(max, e.seq), 0);

    void (async () => {
      let aborted = false;
      try {
        const res = await fetch(`/api/research/${enc(runId)}/events?from=${fromSeq}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(String(res.status));
        for await (const frame of events(res)) {
          if (ctrl.signal.aborted) break;
          applyProgress(runId, frame as unknown as ResearchProgress);
        }
      } catch (err) {
        aborted = err instanceof Error && err.name === 'AbortError';
      } finally {
        if (streams.get(runId) === ctrl) streams.delete(runId);
      }
      if (aborted) return;
      const latest = await refreshRun(runId);
      if (latest && isActiveStatus(latest.status) && !streams.has(runId)) {
        const timer = window.setTimeout(() => {
          reconnectTimers.delete(runId);
          follow(runId);
        }, 2000);
        reconnectTimers.set(runId, timer);
      }
    })();
  }

  async function loadForChat(chatId: string | null) {
    const seq = ++loadSeq;
    stopAllStreams();
    runs.value = [];
    activeRunId.value = null;
    triage.value = null;
    editingRunId.value = null;
    followUpRunId.value = null;
    clearErrors();
    if (!chatId || !available.value) return;
    try {
      const { runs: summaries } = await api.get<ResearchList>(`/api/research?chatId=${enc(chatId)}`);
      if (seq !== loadSeq) return;
      if (!summaries.length) return;
      const loaded = await Promise.all(
        summaries.map((s) => api.get<ResearchReply>(`/api/research/${enc(s.id)}`).then((r) => r.run).catch(() => null))
      );
      if (seq !== loadSeq) return;
      const valid = loaded.filter((r): r is ResearchRun => Boolean(r)).sort((a, b) => a.createdAt - b.createdAt);
      for (const r of valid) upsertRun(r);
    } catch {
      /* ignore transient load errors when switching chats */
    }
  }

  function toggleEnabled(on?: boolean) {
    if (!available.value) { enabled.value = false; return; }
    enabled.value = on ?? !enabled.value;
    if (enabled.value) {
      // Starting a new research leaves follow-up mode.
      leaveFollowUp(false);
    } else {
      triage.value = null;
      clearErrors();
    }
  }

  function setMode(next: ResearchMode) {
    if (next === 'deep' && !allowDeep.value) { mode.value = 'standard'; return; }
    mode.value = next;
  }

  /** Whether the chat a request was made in is no longer on screen; the same chat redrawn in place still is. */
  const left = (from: typeof chat.model) => chat.model !== from && (!from.chat.id || chat.chatId !== from.chat.id);

  async function submitQuestion(rawQuestion: string) {
    const question = rawQuestion.trim();
    if (!question || submitting.value) return;
    clearErrors();
    triage.value = null;
    submitting.value = true;
    const from = chat.model;
    try {
      const result = await api.post<ResearchTriage>('/api/research/triage', { question });
      // Gone to another chat meanwhile: the question waits in the box of the one it was typed in.
      if (left(from)) { chat.giveBack(from, question, false); return; }
      if (result.simple) {
        triage.value = { question, mode: mode.value };
        return;
      }
      await createRun(question, mode.value);
    } catch (err) {
      chat.giveBack(from, question, false);
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      submitting.value = false;
    }
  }

  async function answerQuickly() {
    const pending = triage.value;
    if (!pending) return;
    triage.value = null;
    enabled.value = false;
    chat.draft = pending.question;
    await chat.send();
  }

  async function researchAnyway() {
    const pending = triage.value;
    if (!pending || submitting.value) return;
    triage.value = null;
    submitting.value = true;
    const from = chat.model;
    try {
      await createRun(pending.question, pending.mode);
    } catch (err) {
      chat.giveBack(from, pending.question, false);
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      submitting.value = false;
    }
  }

  function dismissTriage() {
    triage.value = null;
  }

  async function createRun(question: string, runMode: ResearchMode) {
    clearErrors();
    leaveFollowUp(false);
    const effectiveMode: ResearchMode = runMode === 'deep' && !allowDeep.value ? 'standard' : runMode;
    const from = chat.model;
    const { run, chat: createdChat } = await api.post<ResearchReply>('/api/research', {
      ...(chat.chatId ? { chatId: chat.chatId } : { chatId: '' }),
      question,
      mode: effectiveMode
    });
    // Gone to another chat meanwhile: the research runs in its own, listed in the sidebar.
    if (left(from)) { void chats.load(); return; }
    // If this started on a fresh chat and the server created one, adopt it like a normal new chat.
    const newChatId = createdChat?.id || (!chat.chatId ? run.chatId : '');
    if (newChatId && newChatId !== chat.chatId) {
      const title = createdChat?.title || run.question.slice(0, 80);
      adoptedChatId = newChatId;
      chat.model.chat.id = newChatId;
      chat.model.chat.title = title;
      if (!chats.chats.some((c) => c.id === newChatId)) {
        chats.chats.unshift({ id: newChatId, title, updated_at: Date.now() });
      }
      if (!chat.temporary) {
        const url = `${location.pathname}?chat=${enc(newChatId)}`;
        if (url !== location.pathname + location.search) history.replaceState(null, '', url);
      }
      void chats.load().then(() => {
        const row = chats.chats.find((c) => c.id === newChatId);
        if (row && chat.chatId === newChatId) chat.model.chat.title = row.title;
      });
    }
    for (const row of chats.chats) if (row.id === run.chatId) row.research = true;
    enabled.value = false; // later messages in this chat are not a second research
    upsertRun(run);
  }

  function beginEdit(runId: string) {
    editingRunId.value = runId;
    followUpRunId.value = null;
    clearErrors();
    chat.focusTick++;
  }

  function cancelEdit() {
    editingRunId.value = null;
  }

  async function submitEdit(rawInstruction: string) {
    const instruction = rawInstruction.trim();
    const runId = editingRunId.value;
    if (!instruction || !runId || submitting.value) return;
    const run = runs.value.find((r) => r.id === runId);
    const latestPlan = run?.plans.at(-1);
    if (!run || !latestPlan) return;
    clearErrors();
    submitting.value = true;
    const from = chat.model;
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.patch<ResearchReply>(`/api/research/${enc(runId)}/plan`, {
        version: latestPlan.version,
        instruction
      });
      editingRunId.value = null;
      upsertRun(updated);
    } catch (err) {
      chat.giveBack(from, instruction, false);
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      submitting.value = false;
      setRunBusy(runId, false);
    }
  }

  async function startRun(runId: string) {
    const run = runs.value.find((r) => r.id === runId);
    const latestPlan = run?.plans.at(-1);
    if (!run || !latestPlan || busyRunIds.value[runId]) return;
    clearErrors();
    if (editingRunId.value === runId) editingRunId.value = null;
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.post<ResearchReply>(`/api/research/${enc(runId)}/start`, {
        version: latestPlan.version
      });
      upsertRun(updated);
      openPanel(updated.id, 'progress');
    } catch (err) {
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      setRunBusy(runId, false);
    }
  }

  async function stopRun(runId: string) {
    if (busyRunIds.value[runId]) return;
    clearErrors();
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.post<ResearchReply>(`/api/research/${enc(runId)}/stop`, {});
      upsertRun(updated);
    } catch (err) {
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      setRunBusy(runId, false);
    }
  }

  async function resumeRun(runId: string) {
    if (busyRunIds.value[runId]) return;
    clearErrors();
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.post<ResearchReply>(`/api/research/${enc(runId)}/resume`, {});
      upsertRun(updated);
      openPanel(updated.id, 'progress');
    } catch (err) {
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      setRunBusy(runId, false);
    }
  }

  async function writeRun(runId: string) {
    if (busyRunIds.value[runId]) return;
    clearErrors();
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.post<ResearchReply>(`/api/research/${enc(runId)}/write`, {});
      upsertRun(updated);
      openPanel(updated.id, 'progress');
    } catch (err) {
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      setRunBusy(runId, false);
    }
  }

  async function retryRun(runId: string) {
    const run = runs.value.find((r) => r.id === runId);
    if (!run || busyRunIds.value[runId]) return;
    // If the run failed before any plan existed, create a fresh run with the same question.
    if (!run.plans.length) {
      submitting.value = true;
      setRunBusy(runId, true);
      try {
        await createRun(run.question, run.mode);
      } catch (err) {
        handleError(err);
      } finally {
        submitting.value = false;
        setRunBusy(runId, false);
      }
      return;
    }
    await resumeRun(runId);
  }

  function beginFollowUp(runId: string) {
    const run = runs.value.find((r) => r.id === runId);
    if (run) dismissedFollowUp.delete(run.chatId);
    followUpRunId.value = runId;
    editingRunId.value = null;
    enabled.value = false;
    clearErrors();
    chat.focusTick++;
  }

  function leaveFollowUp(rememberDismiss = true) {
    if (rememberDismiss && followUpRunId.value) {
      const run = runs.value.find((r) => r.id === followUpRunId.value);
      const key = run ? reportKey(run) : null;
      if (run && key) dismissedFollowUp.set(run.chatId, key);
    }
    followUpRunId.value = null;
  }

  function cancelFollowUp() {
    leaveFollowUp(true);
  }

  async function submitFollowUp(rawQuestion: string) {
    const question = rawQuestion.trim();
    const runId = followUpRunId.value;
    if (!question || !runId || submitting.value) return;
    clearErrors();
    submitting.value = true;
    const from = chat.model;
    setRunBusy(runId, true);
    try {
      const { run: updated } = await api.post<ResearchReply>(`/api/research/${enc(runId)}/follow-up`, { question });
      followUpRunId.value = null;
      upsertRun(updated);
      openPanel(updated.id, 'progress');
    } catch (err) {
      chat.giveBack(from, question, false);
      if (isPlanRevisionLimitError(err)) {
        editingRunId.value = null;
        error.value = 'This research plan has reached its revision limit. Start with the current plan or create a new research.';
      } else {
        handleError(err);
      }
    } finally {
      submitting.value = false;
      setRunBusy(runId, false);
    }
  }

  function openPanel(runId: string, tab?: ResearchTab) {
    const run = runs.value.find((r) => r.id === runId);
    if (!run) return;
    // Only one right-side pane is docked at a time.
    if (viewer.current) viewer.close();
    activeRunId.value = runId;
    panelTab.value = tab ?? (run.reports.length > 0 && !isActiveStatus(run.status) ? 'report' : 'progress');
  }

  function closePanel() {
    activeRunId.value = null;
  }

  function init() {
    if (initialized) return;
    initialized = true;

    watch(() => chat.chatId, (id) => {
      if (id && id === adoptedChatId) { adoptedChatId = null; return; }
      adoptedChatId = null;
      if (id) enabled.value = false;
      void loadForChat(id);
    }, { immediate: true });
    watch(available, (ok) => {
      if (!ok) {
        enabled.value = false;
        stopAllStreams();
        runs.value = [];
        activeRunId.value = null;
      } else if (chat.chatId && !runs.value.length) {
        void loadForChat(chat.chatId);
      }
    });

    addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      for (const r of runs.value) {
        if (isActiveStatus(r.status)) {
          void refreshRun(r.id);
          follow(r.id);
        }
      }
    });
  }

  return {
    available,
    allowDeep,
    enabled,
    mode,
    runs,
    activeRunId,
    activeRun,
    followUpRun,
    panelTab,
    docked,
    hasActiveRun,
    hasContent,
    triage,
    editingRunId,
    followUpRunId,
    submitting,
    busyRunIds,
    error,
    quotaError,
    elapsedMs,
    toggleEnabled,
    setMode,
    submitQuestion,
    answerQuickly,
    researchAnyway,
    dismissTriage,
    beginEdit,
    cancelEdit,
    submitEdit,
    startRun,
    stopRun,
    resumeRun,
    writeRun,
    retryRun,
    beginFollowUp,
    leaveFollowUp,
    cancelFollowUp,
    submitFollowUp,
    openPanel,
    closePanel,
    clearErrors,
    init
  };
});
