<script setup lang="ts">
import { ref } from 'vue';
import { api } from '../../core/api.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import type { MemoriesReply, MemoryReply, MemoriesDeletedReply, MemoryKind, MemoryView } from '../../../../shared/api.ts';

const memories = ref<MemoryView[]>([]);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const editing = ref<string | null>(null);
const content = ref('');
const kind = ref<MemoryKind>('episodic');

async function load() {
  loading.value = true;
  error.value = '';
  try { memories.value = (await api.get<MemoriesReply>('/api/memories')).memories; }
  catch (err) { error.value = `Couldn't load memories: ${err.message}`; }
  finally { loading.value = false; }
}
const { isOpen } = usePanel(PANEL.MEMORY, { onOpen: load });

function edit(memory: MemoryView) {
  editing.value = memory.id;
  content.value = memory.content;
  kind.value = memory.kind;
  error.value = '';
}
async function save(memory: MemoryView) {
  if (!content.value.trim()) { error.value = 'Memory text cannot be empty.'; return; }
  busy.value = true;
  error.value = '';
  try {
    const result = await api.patch<MemoryReply>(`/api/memories/${encodeURIComponent(memory.id)}`, { content: content.value.trim(), kind: kind.value });
    memories.value = memories.value.map((item) => item.id === memory.id ? result.memory : item);
    editing.value = null;
  } catch (err) { error.value = `Couldn't save memory: ${err.message}`; }
  finally { busy.value = false; }
}
async function remove(memory?: MemoryView) {
  const question = memory ? `Delete this memory?\n\n${memory.content}` : 'Delete all of your memories? This cannot be undone.';
  if (!confirm(question)) return;
  busy.value = true;
  error.value = '';
  try {
    await api.del<MemoriesDeletedReply>(memory ? `/api/memories/${encodeURIComponent(memory.id)}` : '/api/memories');
    memories.value = memory ? memories.value.filter((item) => item.id !== memory.id) : [];
    if (!memory || editing.value === memory.id) editing.value = null;
  } catch (err) { error.value = `Couldn't delete memories: ${err.message}`; }
  finally { busy.value = false; }
}
</script>

<template>
  <section :id="PANEL.MEMORY" class="set-panel" :class="{ open: isOpen }" aria-label="Memory">
    <div class="panel-head"><h2>Memory</h2></div>
    <div class="settings-content">
      <section class="set-group">
        <header><h3>Your memories</h3><p>Review what the assistant remembers about you. Profile memories are included in every recall.</p></header>
        <div v-if="memories.length" class="page-toolbar"><button type="button" :disabled="busy" @click="remove()">Delete all memories</button></div>
        <p v-if="error" role="alert">{{ error }}</p>
        <p v-if="loading" role="status">Loading memoriesâ€¦</p>
        <p v-else-if="!memories.length && !error">No memories yet.</p>
        <div v-for="memory in memories" :key="memory.id" class="memory-entry">
          <template v-if="editing === memory.id">
            <div class="set-grid">
              <div class="span-2"><label :for="`memory-content-${memory.id}`">Memory</label><textarea :id="`memory-content-${memory.id}`" v-model="content" rows="3" :disabled="busy" /></div>
              <div><label :for="`memory-kind-${memory.id}`">Kind</label><select :id="`memory-kind-${memory.id}`" v-model="kind" :disabled="busy"><option value="profile">Profile</option><option value="episodic">Episodic</option></select></div>
            </div>
            <div class="memory-actions"><button type="button" :disabled="busy" @click="editing = null">Cancel</button><button type="button" :disabled="busy" @click="save(memory)">Save memory</button></div>
          </template>
          <template v-else>
            <p class="memory-content">{{ memory.content }}</p>
            <small>{{ memory.kind === 'profile' ? 'Profile' : 'Episodic' }}<template v-if="memory.projectName"> · {{ memory.projectName }}</template></small>
            <div class="memory-actions"><button type="button" :disabled="busy" @click="edit(memory)">Edit</button><button type="button" :disabled="busy" @click="remove(memory)">Delete</button></div>
          </template>
        </div>
      </section>
    </div>
  </section>
</template>

<style scoped>
.memory-entry { padding: 1rem 0; border-top: 1px solid var(--line); }
.memory-content { white-space: pre-wrap; overflow-wrap: anywhere; }
.memory-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .5rem; }
</style>
