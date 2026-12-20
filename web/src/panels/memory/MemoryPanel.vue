<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import Icon from '../../ui/Icon.vue';
import Select from '../../ui/Select.vue';
import type { MemoriesReply, MemoryReply, MemoriesDeletedReply, MemoryKind, MemoryView } from '../../../../shared/api.ts';

const KIND_LABEL: Record<MemoryKind, string> = { profile: t('Profile'), episodic: t('Episodic') };

const memories = ref<MemoryView[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const editing = ref<string | null>(null);
const content = ref('');
const kind = ref<MemoryKind>('episodic');
const filter = ref<MemoryKind | 'all'>('all');

const shown = computed(() => filter.value === 'all' ? memories.value : memories.value.filter((item) => item.kind === filter.value));
const filters = computed(() => (['all', 'profile', 'episodic'] as const).map((key) => ({
  key,
  label: key === 'all' ? t('All') : KIND_LABEL[key],
  n: key === 'all' ? memories.value.length : memories.value.filter((item) => item.kind === key).length,
})));
const day = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });

async function load() {
  loading.value = true;
  error.value = '';
  try { memories.value = (await api.get<MemoriesReply>('/api/memories')).memories; }
  catch (err) { error.value = t("Couldn't load memories: {error}", { error: err.message }); }
  finally { loading.value = false; }
}
const { isOpen } = usePanel(PANEL.MEMORY, { onOpen: load });

function show(key: MemoryKind | 'all') {
  filter.value = key;
  editing.value = null;
}
function edit(memory: MemoryView) {
  editing.value = memory.id;
  content.value = memory.content;
  kind.value = memory.kind;
  error.value = '';
}
async function save(memory: MemoryView) {
  if (!content.value.trim()) { error.value = t('Memory text cannot be empty.'); return; }
  busy.value = true;
  error.value = '';
  try {
    const result = await api.patch<MemoryReply>(`/api/memories/${encodeURIComponent(memory.id)}`, { content: content.value.trim(), kind: kind.value });
    memories.value = memories.value.map((item) => item.id === memory.id ? result.memory : item);
    editing.value = null;
  } catch (err) { error.value = t("Couldn't save memory: {error}", { error: err.message }); }
  finally { busy.value = false; }
}
async function remove(memory?: MemoryView) {
  const question = memory ? t('Delete this memory?\n\n{content}', { content: memory.content }) : t('Delete all of your memories? This cannot be undone.');
  if (!confirm(question)) return;
  busy.value = true;
  error.value = '';
  try {
    await api.del<MemoriesDeletedReply>(memory ? `/api/memories/${encodeURIComponent(memory.id)}` : '/api/memories');
    memories.value = memory ? memories.value.filter((item) => item.id !== memory.id) : [];
    if (!memory || editing.value === memory.id) editing.value = null;
    if (!memories.value.length) filter.value = 'all';
  } catch (err) { error.value = t("Couldn't delete memories: {error}", { error: err.message }); }
  finally { busy.value = false; }
}
</script>

<template>
  <section :id="PANEL.MEMORY" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Memory')">
    <div class="panel-head"><h2>{{ t('Memory') }}</h2></div>
    <div class="settings-content">
      <div v-if="memories.length" class="page-toolbar memory-toolbar">
        <div class="adm-filters" role="group" :aria-label="t('Show')">
          <button v-for="item in filters" :key="item.key" type="button" class="adm-filter" :class="{ active: filter === item.key }" :aria-pressed="filter === item.key" @click="show(item.key)">
            <span>{{ item.label }}</span><span class="adm-count">{{ item.n }}</span>
          </button>
        </div>
      </div>
      <section class="set-group">
        <header><h3>{{ t('Your memories') }}</h3><p>{{ t('What the assistant remembers about you. Visible profile memories are included in the chat prompt.') }}</p></header>
        <p v-if="error" class="long-err" role="alert">{{ error }}</p>
        <p v-if="loading && !memories.length" class="empty" role="status">{{ t('Loading memories…') }}</p>
        <p v-else-if="!memories.length && !error" class="empty">{{ t('No memories yet.') }}</p>
        <p v-else-if="memories.length && !shown.length" class="empty">{{ filter === 'profile' ? t('No profile memories.') : t('No episodic memories.') }}</p>
        <!-- Keyed by the filter: a new filter swaps the list at once; only a deleted entry fades out. -->
        <TransitionGroup :key="filter" tag="ul" name="memory" class="memory-list">
          <li v-for="memory in shown" :key="memory.id" class="memory-entry" :class="{ editing: editing === memory.id }">
            <form v-if="editing === memory.id" class="memory-form" @submit.prevent="save(memory)" @keydown.esc.stop.prevent="editing = null">
              <textarea v-model="content" rows="3" :aria-label="t('Memory text')" :disabled="busy" />
              <div class="memory-form-foot">
                <Select v-model="kind" :aria-label="t('Kind')" :disabled="busy"><option value="profile">{{ t('Profile') }}</option><option value="episodic">{{ t('Episodic') }}</option></Select>
                <button type="button" :disabled="busy" @click="editing = null">{{ t('Cancel') }}</button>
                <button type="submit" class="primary" :disabled="busy">{{ t('Save memory') }}</button>
              </div>
            </form>
            <template v-else>
              <div class="memory-text">
                <p>{{ memory.content }}</p>
                <small>
                  <span class="chip" :class="{ 'chip-default': memory.kind === 'profile' }">{{ KIND_LABEL[memory.kind] }}</span>
                  <span v-if="memory.projectName">{{ memory.projectName }}</span>
                  <span>{{ day(memory.updatedAt) }}</span>
                </small>
              </div>
              <div class="memory-actions">
                <button type="button" class="icon-btn" :aria-label="t('Edit memory')" :title="t('Edit')" :disabled="busy" @click="edit(memory)"><Icon name="edit" /></button>
                <button type="button" class="icon-btn memory-delete" :aria-label="t('Delete memory')" :title="t('Delete')" :disabled="busy" @click="remove(memory)"><Icon name="trash" /></button>
              </div>
            </template>
          </li>
        </TransitionGroup>
      </section>
      <div v-if="memories.length" class="set-foot"><button type="button" class="danger" :disabled="busy" @click="remove()">{{ t('Delete all memories') }}</button></div>
    </div>
  </section>
</template>

<style scoped>
.memory-toolbar { width: min(46rem, 100%); margin: .75rem 0 1rem; }
.memory-list { list-style: none; margin: 0 -.5rem; padding: 0; animation: memory-in .18s ease-out; }
.memory-entry {
  display: flex; align-items: flex-start; gap: .75rem; padding: .625rem .5rem;
  border-top: 1px solid color-mix(in srgb, var(--line) 60%, transparent); transition: background-color .15s ease;
}
.memory-entry:first-child { border-top: 0; }
.memory-entry:hover:not(.editing) { background: color-mix(in srgb, var(--fg) 4%, transparent); }
.memory-text { flex: 1; min-width: 0; }
.memory-text p { margin: 0; font-size: var(--fs-small); line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.memory-text small { display: flex; flex-wrap: wrap; align-items: center; gap: .25rem .625rem; margin-top: .375rem; }
.memory-actions { display: flex; flex: none; gap: .125rem; }
.memory-delete:hover { color: var(--err); }
.memory-form { flex: 1; min-width: 0; animation: memory-in .18s ease-out; }
.memory-form textarea { width: 100%; field-sizing: content; min-height: 5rem; max-height: 40vh; font-size: var(--fs-small); line-height: 1.5; }
.memory-form-foot { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; margin-top: .5rem; }
.memory-form-foot select { width: auto; margin-right: auto; }
.memory-leave-active { transition: opacity .18s ease; }
.memory-leave-to { opacity: 0; }
@keyframes memory-in { from { opacity: 0; transform: translateY(-.25rem); } }
@container (max-width: 32rem) {
  .memory-toolbar { margin: .5rem 0 .875rem; }
  .adm-filters { width: 100%; gap: .25rem; }
  .adm-filter { flex: 1 0 auto; justify-content: center; gap: .25rem; padding-inline: .375rem; min-height: 2.5rem; }
  .memory-entry:not(.editing) {
    display: grid; grid-template-columns: minmax(0, 1fr) auto;
    align-items: center; gap: .375rem .5rem; padding-block: 1rem .5rem;
  }
  .memory-text { display: contents; }
  .memory-text p { grid-column: 1 / -1; font-size: var(--fs-body); line-height: 1.55; }
  .memory-text small { margin: 0; overflow-wrap: anywhere; }
  .memory-actions .icon-btn { width: 2.75rem; height: 2.75rem; }
  .memory-form textarea { font-size: max(16px, var(--fs-body)); }
}
@media (prefers-reduced-motion: reduce) {
  .memory-entry, .memory-leave-active { transition: none; }
  .memory-list, .memory-form { animation: none; }
}
</style>
