<script setup lang="ts">
/**
 * The model chip's menu: how hard the current model thinks, and which model
 * answers. In tier 3 the pick is personal (saved per person); otherwise it is
 * the deployment's model, for everyone.
 */
import { computed, nextTick, onMounted, ref } from 'vue';
import { catalog, loadCatalog, type Model } from './model_catalog.ts';
import { api } from '../../core/api.ts';
import { useSession } from '../../stores/session.ts';
import { useConfig } from '../../stores/config.ts';
import { useChat } from '../../stores/chat.ts';
import { levelName } from './levels.ts';
import { t } from '../../i18n/i18n.ts';

const emit = defineEmits<{ close: [] }>();
const session = useSession();
const config = useConfig();
const chat = useChat();

// Catalogs longer than this get a search box.
const SEARCH_FROM = 8;

const models = computed<Model[] | null>(() => catalog.value?.models ?? null);
const supported = computed(() => catalog.value?.supported ?? true);
// A configured catalog is closed: labels only, no typing arbitrary ids.
const closed = computed(() => catalog.value?.closed ?? false);
const query = ref('');
const searchEl = ref<HTMLInputElement>();
const listEl = ref<HTMLElement>();

const current = computed(() => (session.personal ? session.me.model : config.model));
const lockedOut = computed(() => !session.personal && config.isLocked('model'));
const thinking = computed(() => session.me.thinking);
const searchable = computed(() => !closed.value || (models.value?.length || 0) > SEARCH_FROM);
// One model in the catalog, and it is the one in use: there is nothing to pick.
const only = computed(() => (!searchable.value && models.value?.length === 1 && models.value[0]?.id === current.value ? models.value[0] : null));

const hits = computed(() => {
  const q = query.value.trim().toLowerCase();
  return (models.value || []).filter((m) => !q || (!closed.value && m.id.toLowerCase().includes(q))
    || (m.name || '').toLowerCase().includes(q) || (m.description || '').toLowerCase().includes(q)).slice(0, 200);
});
// Typing an exact id always works, listed or not: local runtimes and private
// deployments often serve models /models never mentions.
const typed = computed(() => {
  const t = query.value.trim();
  return t && !closed.value && !(models.value || []).some((m) => m.id === t) ? t : '';
});

async function choose(id: string | undefined) {
  emit('close');
  if (!id || id === current.value) return;
  // The chip says the new model at once; saving and re-reading happen behind it.
  const picked = models.value?.find((m) => m.id === id);
  const label = (closed.value && picked?.name) || id;
  if (session.personal) Object.assign(session.me, { model: id, modelLabel: label });
  else if (config.cfg) Object.assign(config.cfg, { model: id, modelLabel: label });
  try {
    if (session.personal) await api.post('/api/me/prefs', { model: id });
    else await api.post('/api/config', { model: id });
  } catch (err) { chat.addError(err.message); }
  // The new model's capabilities and thinking levels; after a refusal, the model still in use.
  await Promise.all([config.load(), session.loadAccess()]);
}

function onEnter() {
  // Exact id first, then the top match, then whatever was typed.
  const q = query.value.trim();
  const first = hits.value[0]?.id;
  if (closed.value) { if (first) choose(first); return; }
  choose((models.value || []).some((m) => m.id === q) ? q : first || q);
}

const whoSets = computed(() => (session.personal ? t('set by your administrator') : t('fixed for this model')));

onMounted(async () => {
  if (lockedOut.value) return;
  // Known already, it shows at once and is refreshed behind; otherwise it is waited for.
  if (catalog.value) loadCatalog(); else await loadCatalog();
  // With the search box, focus starts there; without it, on the model in use.
  // Not on a touch screen: focusing the search box would raise the keyboard over the list.
  if (searchable.value) { if (!matchMedia('(pointer: coarse)').matches) nextTick(() => searchEl.value?.focus()); }
  else nextTick(() => (listEl.value?.querySelector<HTMLElement>('[aria-checked="true"]') || listEl.value?.querySelector<HTMLElement>('.pop-model'))?.focus());
});
</script>

<template>
  <div v-if="lockedOut" class="pop-note">
    {{ config.readOnly ? t('The model is managed by your administrator.') : t('The model is set in code and cannot be switched here.') }}
  </div>
  <template v-else>
    <!-- Not before the catalog is known: whether there is a search box depends on it, and showing it first made it vanish again. -->
    <input v-if="models !== null && searchable" ref="searchEl" v-model="query" class="pop-search" type="search" :aria-label="t('Search models')"
           :placeholder="closed ? t('Search models') : t('Search models or type an id')" @keydown.enter.prevent="onEnter">
    <div v-else class="pop-label">{{ models?.length === 1 ? t('Model') : t('Models') }}</div>
    <div ref="listEl" class="pop-scroll">
      <div v-if="models === null" class="pop-skeleton" role="status" :aria-label="t('Loading models…')"><span v-for="n in 4" :key="n" /></div>
      <div v-else-if="only" class="pop-item pop-model pop-only">
        <span class="pop-name">{{ only.name }}</span><span v-if="only.description" class="pop-meta">{{ only.description }}</span>
      </div>
      <template v-else>
        <button v-for="m in hits" :key="m.id" type="button" class="pop-item pop-model" role="menuitemradio"
                :aria-checked="m.id === current" @click="choose(m.id)">
          <span class="pop-name">{{ closed ? m.name : m.id }}</span>
          <span v-if="closed ? m.description : m.name" class="pop-meta">{{ closed ? m.description : m.name }}</span>
        </button>
        <button v-if="typed" type="button" class="pop-item" @click="choose(typed)">{{ t('Use "{id}"', { id: typed }) }}</button>
        <div v-if="!hits.length && !typed" class="pop-note">
          {{ supported ? t('No models match.') : t('This provider does not list its models. Type a model id and press Enter.') }}
        </div>
      </template>
    </div>
  </template>
  <div v-if="thinking" class="pop-think">
    <hr class="pop-sep">
    <div class="pop-label">{{ t('Thinking') }}</div>
    <div v-if="thinking.choices.length < 2" class="pop-note">{{ levelName(thinking.default) }} · {{ whoSets }}</div>
    <template v-else>
      <div class="think-seg" role="radiogroup" :aria-label="t('Thinking level')">
        <button v-for="level in thinking.choices" :key="level" type="button" role="radio" :aria-checked="level === session.thinkingPick"
                @click="session.setThinkingPick(level)">{{ levelName(level) }}</button>
      </div>
    </template>
  </div>
</template>
