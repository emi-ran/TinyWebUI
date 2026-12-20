<script setup lang="ts">
import Select from '../../ui/Select.vue';
/**
 * Token usage and cost. The server hands back one row per calendar day;
 * everything coarser (years, months) is folded here, since a year of daily
 * rows is cheap to carry but expensive to re-derive per click.
 *
 * Read top-down: the totals, then usage over time (the one part that drills
 * down by period), then the breakdowns, then the diagnostics (where the
 * tokens went, why the cache missed), folded away until asked for.
 */
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { APP_NAME } from '../../../../shared/brand.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import type { AttributionTotal, DayUsage, UsageReply, UsageStatistics } from '../../../../shared/api.ts';

type ModelTotal = { model: string, in: number, out: number, cached: number, requests: number };
type Day = DayUsage;

const days = ref<Day[]>([]);
const stats = ref<UsageStatistics | null>(null);
const targets = ref<UsageStatistics['targets']>([]);
const error = ref('');
const loaded = ref(false);
// Drill-down: [] is every year, ['2026'] its months, ['2026', '2026-03'] its days.
const path = ref<string[]>([]);
// '' is everything, else JSON of { model, provider? }.
const selected = ref('');
let request = 0;

const fmt = (n: number | null | undefined) => (n == null ? '—' : Math.round(n).toLocaleString(locale));
const pct = (share: number | null | undefined) => (share == null ? '—' : `${(share * 100).toFixed(1)}%`);
/** Money as people read it: cents once it is a dollar or more, two significant digits below that. */
function money(v: number | null | undefined) {
  if (v == null) return '—';
  if (v === 0) return '$0';
  const a = Math.abs(v);
  if (a >= 1) return `$${v.toFixed(2)}`;
  return `$${v.toFixed(Math.min(8, Math.max(2, 1 - Math.floor(Math.log10(a)))))}`;
}

// A model keeps its colour for the whole session, at every drill-down level
// and whatever the filter, in the chart palette's fixed order.
const SERIES = 8;
const colors = new Map<string, number>();
function colorFor(model: string) {
  if (!colors.has(model)) colors.set(model, colors.size % SERIES + 1);
  return `var(--chart-${colors.get(model)})`;
}

function sumModels(rows: Day[]): ModelTotal[] {
  const totals = new Map<string, ModelTotal>();
  for (const row of rows) for (const m of row.models) {
    const t = totals.get(m.model) || { model: m.model, in: 0, out: 0, cached: 0, requests: 0 };
    t.in += m.in; t.out += m.out; t.cached += m.cached; t.requests += m.requests || 0;
    totals.set(m.model, t);
  }
  return [...totals.values()].sort((a, b) => b.in + b.out - (a.in + a.out));
}
const sumTotals = (list: ModelTotal[]) => list.reduce((t, m) => ({ in: t.in + m.in, out: t.out + m.out, cached: t.cached + m.cached }), { in: 0, out: 0, cached: 0 });

/* ---------- totals (all time, for the model filter) ---------- */

const cache = computed<Partial<UsageStatistics['cache']>>(() => stats.value?.cache || {});
const allModels = computed(() => sumModels(days.value));
const allTotals = computed(() => sumTotals(allModels.value));
const priced = computed(() => Boolean(stats.value?.pricedRounds));

const kpis = computed(() => {
  const s = stats.value;
  if (!s?.rounds) return [];
  const tot = allTotals.value;
  const c = cache.value;
  return [
    { label: t('Requests'), value: fmt(s.rounds), sub: s.completedAnswers ? t('{n} answers', { n: fmt(s.completedAnswers) }) : '' },
    { label: t('Input tokens'), value: fmt(tot.in), sub: tot.cached ? t('{n} from cache', { n: fmt(tot.cached) }) : '' },
    { label: t('Output tokens'), value: fmt(tot.out), sub: '' },
    { label: t('Cache hit rate'), value: pct(c.hitShare), sub: c.reportedRounds ? t('of input, where reported') : t('not reported') },
    { label: t('Cost'), value: priced.value ? money(s.reportedCost) : '—',
      sub: !priced.value ? t('not reported by provider') : c.saved ? t('{amount} saved by cache', { amount: money(c.saved) }) : '' }
  ];
});

// Only what is off: full coverage needs no sentence.
const coverage = computed(() => {
  const s = stats.value;
  if (!s?.rounds) return '';
  const notes: string[] = [];
  if (s.pricedRounds < s.rounds) notes.push(t('{priced} of {total} requests reported a cost', { priced: fmt(s.pricedRounds), total: fmt(s.rounds) }));
  if (s.pricedAnswers < s.completedAnswers) notes.push(t('{priced} of {total} answers fully priced', { priced: fmt(s.pricedAnswers), total: fmt(s.completedAnswers) }));
  if (!cache.value.reportedRounds) notes.push(t('no provider has reported cache figures yet'));
  if (s.auxiliary?.requests) notes.push(t('conversation summaries ({requests} requests, {cost}) are not counted above', { requests: fmt(s.auxiliary.requests), cost: money(s.auxiliary.cost) }));
  return notes.length ? `${notes.join('; ')}.` : '';
});

/* ---------- over time (drills down by period) ---------- */

const level = computed(() => (path.value.length === 0 ? 'year' : path.value.length === 1 ? 'month' : 'day'));
const scoped = computed(() => (path.value.length ? days.value.filter((d) => d.day.startsWith(path.value[path.value.length - 1] as string)) : days.value));
const scopedTotals = computed(() => sumTotals(sumModels(scoped.value)));
const canDrill = computed(() => path.value.length < 2);
const MONTHS = [t('Jan'), t('Feb'), t('Mar'), t('Apr'), t('May'), t('Jun'), t('Jul'), t('Aug'), t('Sep'), t('Oct'), t('Nov'), t('Dec')];
const crumbLabel = (key: string) => (key.length === 7 ? `${MONTHS[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}` : key);

/** Bars: years, months in a year, or days. The one place length compares one bar with another. */
const buckets = computed(() => {
  const rows = scoped.value;
  const groups = new Map<string, Day[]>();
  for (const row of rows) {
    const key = level.value === 'year' ? row.day.slice(0, 4) : level.value === 'month' ? row.day.slice(0, 7) : row.day;
    groups.set(key, [...(groups.get(key) || []), row]);
  }
  return [...groups.entries()].map(([key, list]) => {
    const m = sumModels(list);
    const label = level.value === 'year' ? key : level.value === 'month' ? MONTHS[Number(key.slice(5)) - 1] as string : String(Number(key.slice(8)));
    const total = m.reduce((n, x) => n + x.in + x.out, 0);
    const title = [t('{period}: {total} tokens', { period: crumbLabel(key), total: fmt(total) }), ...m.map((x) => t('{model}: {in} in, {out} out', { model: x.model, in: fmt(x.in), out: fmt(x.out) }))].join('\n');
    return { key, label, models: m, total, title };
  }).sort((a, b) => a.key.localeCompare(b.key));
});
const maxBucket = computed(() => Math.max(...buckets.value.map((b) => b.total), 1));
const rangeName = computed(() => (path.value.length ? crumbLabel(path.value[path.value.length - 1] as string) : t('all time')));

/* ---------- by model, tools, averages ---------- */

const byModel = computed(() => {
  const costs = new Map((stats.value?.models || []).map((m) => [m.model, m]));
  return allModels.value.map((m) => {
    const c = costs.get(m.model);
    return { ...m, cost: c?.pricedRounds ? c.cost : null, partial: Boolean(c && c.pricedRounds && c.pricedRounds < c.rounds) };
  });
});
const tools = computed(() => stats.value?.tools || []);
const maxCalls = computed(() => Math.max(1, ...tools.value.map((t) => t.calls)));

const rates = computed(() => (cache.value.rates || []).map((r) => `${r.model}${r.provider ? ` @ ${r.provider}` : ''}: `
  + t('{full}/M full, {cached}/M cached', { full: money(r.full * 1e6), cached: money(r.cache * 1e6) })).join('\n'));
/** Averages with a value; the coverage note says why the others are missing. */
const averages = computed(() => {
  const s = stats.value;
  if (!s?.rounds) return [];
  const c = cache.value;
  return [
    { label: t('Cost per request'), value: s.averageRoundCost == null ? null : money(s.averageRoundCost), hint: '' },
    { label: t('Cost per answer'), value: s.averageAnswerCost == null ? null : money(s.averageAnswerCost), hint: t('All model requests of the answer, tool rounds included.') },
    { label: t('Tokens per answer'), value: s.averageAnswerTokens == null ? null : fmt(s.averageAnswerTokens), hint: t('All rounds of the answer.') },
    { label: t('Requests per answer'), value: s.averageRoundsPerAnswer == null ? null : s.averageRoundsPerAnswer.toFixed(1), hint: '' },
    { label: t('Saved by cache'), value: c.saved == null ? null : `${money(c.saved)}${c.savedShare == null ? '' : ` (${pct(c.savedShare)})`}`,
      hint: t('Against what these requests would have cost with no cache. Where the provider does not report it, it is worked out from the input cost it charged at different cache ratios.') + (rates.value ? `\n\n${rates.value}` : '') }
  ].filter((a) => a.value != null);
});

/* ---------- diagnostics ---------- */

// Ordered like the server's MISS: the first is the one that is ours to fix.
const MISS_LABELS = [
  ['prefix', t('Prefix changed'), t('Something already sent was altered; worth investigating.')],
  ['switch', t('Provider switched'), t('A different upstream served it, with its own cache.')],
  ['expired', t('Expired'), t('More than 5 minutes idle since the previous request.')],
  ['stub', t('Result stubbed'), t('A large tool result switched to its stub after its turn, as planned.')],
  ['provider', t('Provider-side'), t('Same prefix, same upstream, in time, and it still missed.')]
] as const;
const judged = computed(() => (stats.value?.rounds ? cache.value.judged || 0 : 0));
const misses = computed<Record<string, number>>(() => cache.value.misses || {});
const missTotal = computed(() => Object.values(misses.value).reduce((n, v) => n + v, 0));

const CATEGORY_LABELS: Record<string, string> = {
  operator: t('Operator / system prompt'), harness: t('{app} harness', { app: APP_NAME }), mcp_instructions: t('MCP guidance'), checkpoint: t('Conversation summary'),
  tool_schemas: t('Tool schemas'), user_messages: t('User messages (including document notes)'),
  assistant_history: t('Assistant history'), tool_history: t('Tool-call history'), tool_results: t('Tool results'),
  reasoning_history: t('Reasoning resent on wire'), image_allowance: t('Image allowance'), attachments_other: t('Other attachments'),
  system_other: t('Other system content'), reasoning: t('Reasoning / thinking'), tool_generation: t('Tool-call generation'),
  intermediate_text: t('Intermediate assistant text'), final_text: t('Final visible answer'), provider_delta: t('Other / provider delta')
};
const label = (c: string) => CATEGORY_LABELS[c] || c;

const attribution = computed(() => {
  const all = scoped.value.flatMap((d) => d.models);
  const snapshots = all.map((m) => m.attribution).filter((a): a is AttributionTotal => Boolean(a));
  const requests = snapshots.reduce((n, s) => n + s.requests, 0);
  const totalRequests = all.reduce((n, m) => n + (m.requests || 0), 0);
  const sides = (['input', 'output'] as const).map((side) => {
    const buckets = new Map<string, { category: string, source: string, tokens: number }>();
    let total = 0;
    let reported = 0;
    for (const s of snapshots) {
      total += s[side].total; reported += s[side].reported;
      for (const b of s[side].buckets) {
        const key = JSON.stringify([b.category, b.source]);
        const item = buckets.get(key) || { category: b.category, source: b.source, tokens: 0 };
        item.tokens += b.tokens;
        buckets.set(key, item);
      }
    }
    const list = [...buckets.values()].sort((a, b) => b.tokens - a.tokens);
    const complete = reported === requests;
    // A signed provider delta is shown as is, never scaled away: negative
    // means the estimates exceed the provider's own total.
    const negative = list.some((b) => b.tokens < 0);
    const max = Math.max(1, ...list.map((b) => b.tokens));
    return { side, list, total, reported, complete, negative, max, cached: side === 'input' ? snapshots.reduce((n, s) => n + s.cached, 0) : 0 };
  });
  const overhead = new Map<string, number>();
  for (const s of snapshots) for (const b of s.input.buckets) {
    if (!b.capability) continue;
    const key = `${b.capability} · ${label(b.category)}`;
    overhead.set(key, (overhead.get(key) || 0) + b.tokens);
  }
  return { requests, totalRequests, sides, overhead: [...overhead.entries()].sort((a, b) => b[1] - a[1]) };
});

/* ---------- loading ---------- */

const filterOptions = computed(() => {
  const out: { value: string, text: string }[] = [{ value: '', text: t('All models') }];
  // A model served by several upstreams also gets one entry per upstream:
  // each has its own prices and its own cache.
  for (const t of targets.value) {
    out.push({ value: JSON.stringify({ model: t.model }), text: t.providers.length > 1 ? `${t.model} (${trAllProviders})` : t.model });
    if (t.providers.length > 1) for (const p of t.providers) out.push({ value: JSON.stringify({ model: t.model, provider: p }), text: `${t.model} @ ${p}` });
  }
  return out;
});
const trAllProviders = t('all providers');

async function load() {
  const mine = ++request;
  try {
    const f = selected.value ? JSON.parse(selected.value) : {};
    const q = new URLSearchParams();
    if (f.model) q.set('model', f.model);
    if (f.provider != null) q.set('provider', f.provider);
    const data = await api.get<UsageReply>(`/api/usage${q.size ? `?${q}` : ''}`);
    if (mine !== request) return;
    days.value = data.days || [];
    stats.value = data.statistics || null;
    targets.value = data.statistics?.targets || [];
    path.value = [];
    error.value = '';
    loaded.value = true;
    // A choice that no longer exists (the data changed underneath) would show blank.
    if (!filterOptions.value.some((o) => o.value === selected.value)) selected.value = '';
  } catch (err) {
    if (mine === request) error.value = t("Couldn't load usage ({error}).", { error: err.message });
  }
}

const { isOpen } = usePanel(PANEL.STATISTICS, { onOpen: load });
</script>

<template>
  <section id="statistics" :class="{ open: isOpen }" :aria-label="t('Usage')">
    <div class="panel-head"><h2>{{ t('Usage') }}</h2></div>
    <div class="page-body">
      <div v-if="filterOptions.length > 1" class="page-toolbar">
        <label for="statisticsFilter">{{ t('Show usage for') }}</label>
        <Select id="statisticsFilter" v-model="selected" @change="load">
          <option v-for="o in filterOptions" :key="o.value" :value="o.value">{{ o.text }}</option>
        </Select>
      </div>
      <p v-if="error" class="page-error" role="alert">{{ error }}</p>
      <p v-else-if="loaded && !kpis.length && !days.length" class="page-empty">{{ t('No model usage recorded yet.') }}</p>

      <template v-if="kpis.length">
        <div class="kpis">
          <div v-for="k in kpis" :key="k.label" class="kpi">
            <div class="kpi-label">{{ k.label }}</div>
            <div class="kpi-value">{{ k.value }}</div>
            <div class="kpi-sub">{{ k.sub }}</div>
          </div>
        </div>
        <p v-if="coverage" id="statisticsCoverage" class="page-note">{{ coverage }}</p>
      </template>

      <section v-if="days.length" class="page-section">
        <div class="page-section-h">
          <h3>{{ t('Tokens over time') }}</h3>
          <nav class="crumbs" :aria-label="t('Period')">
            <template v-for="(crumb, i) in ['All time', ...path]" :key="i">
              <span v-if="i" aria-hidden="true">/</span>
              <button v-if="i < path.length" type="button" class="crumb" @click="path = path.slice(0, i)">{{ i ? crumbLabel(crumb) : t(crumb) }}</button>
              <span v-else class="crumb-current" aria-current="page">{{ i ? crumbLabel(crumb) : t(crumb) }}</span>
            </template>
          </nav>
        </div>
        <p class="page-note">
          {{ canDrill ? t('{in} in · {out} out · {cached} cached · select a bar to see its breakdown', { in: fmt(scopedTotals.in), out: fmt(scopedTotals.out), cached: fmt(scopedTotals.cached) }) : t('{in} in · {out} out · {cached} cached', { in: fmt(scopedTotals.in), out: fmt(scopedTotals.out), cached: fmt(scopedTotals.cached) }) }}
        </p>
        <div class="usage-bars">
          <component :is="canDrill ? 'button' : 'div'" v-for="b in buckets" :key="b.key" class="usage-bar-row"
                     :class="{ clickable: canDrill }" :type="canDrill ? 'button' : undefined" :title="b.title"
                     :aria-label="canDrill ? t('Show {period}', { period: crumbLabel(b.key) }) : undefined" @click="canDrill && (path = [...path, b.key])">
            <span class="usage-bar-label">{{ b.label }}</span>
            <span class="usage-bar-track"><span class="usage-bar-fill" :style="{ width: `${Math.max((b.total / maxBucket) * 100, 1)}%` }">
              <span v-for="m in b.models.filter((x) => x.in || x.out)" :key="m.model" class="usage-bar-seg"
                    :style="{ flexGrow: m.in + m.out, background: colorFor(m.model) }" />
            </span></span>
            <span class="usage-bar-count">{{ fmt(b.total) }}</span>
          </component>
        </div>
        <div v-if="allModels.length > 1" class="legend">
          <span v-for="m in allModels" :key="m.model" class="legend-item"><span class="legend-swatch" :style="{ background: colorFor(m.model) }" />{{ m.model }}</span>
        </div>
      </section>

      <section v-if="byModel.length" class="page-section">
        <div class="page-section-h"><h3>{{ t('By model') }}</h3><span class="meta">{{ t('all time') }}</span></div>
        <div class="model-list">
          <div v-for="m in byModel" :key="m.model" class="model-summary">
            <div class="model-heading">
              <h4><span v-if="byModel.length > 1" class="legend-swatch" :style="{ background: colorFor(m.model) }" />{{ m.model }}</h4>
              <span class="meta">{{ m.requests === 1 ? t('1 request') : t('{n} requests', { n: fmt(m.requests) }) }}</span>
            </div>
            <dl>
              <div><dt>{{ t('Input') }}</dt><dd>{{ fmt(m.in) }}</dd></div>
              <div><dt>{{ t('Cached') }}</dt><dd>{{ fmt(m.cached) }}</dd></div>
              <div><dt>{{ t('Output') }}</dt><dd>{{ fmt(m.out) }}</dd></div>
              <div><dt>{{ t('Cost') }}</dt><dd>{{ money(m.cost) }}{{ m.partial ? '*' : '' }}</dd></div>
            </dl>
          </div>
        </div>
        <div class="table-scroll model-table">
          <table class="data-table">
            <thead><tr><th>{{ t('Model') }}</th><th class="num">{{ t('Requests') }}</th><th class="num">{{ t('Input') }}</th><th class="num">{{ t('Cached') }}</th><th class="num">{{ t('Output') }}</th><th class="num">{{ t('Cost') }}</th></tr></thead>
            <tbody>
              <tr v-for="m in byModel" :key="m.model">
                <td class="name"><span v-if="byModel.length > 1" class="legend-swatch" :style="{ background: colorFor(m.model) }" />{{ m.model }}</td>
                <td class="num">{{ fmt(m.requests) }}</td>
                <td class="num">{{ fmt(m.in) }}</td>
                <td class="num">{{ fmt(m.cached) }}</td>
                <td class="num">{{ fmt(m.out) }}</td>
                <td class="num" :title="m.partial ? t('Some requests reported no cost') : undefined">{{ money(m.cost) }}{{ m.partial ? '*' : '' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="stats?.rounds" class="page-section">
        <div class="page-section-h"><h3>{{ t('Tool calls') }}</h3><span class="meta">{{ t('all rounds') }}</span></div>
        <p v-if="!tools.length" class="page-note">{{ t('No tool calls recorded yet.') }}</p>
        <table v-else class="data-table">
          <thead><tr><th>{{ t('Tool') }}</th><th class="bar-col" aria-hidden="true" /><th class="num">{{ t('Calls') }}</th></tr></thead>
          <tbody>
            <tr v-for="t in tools" :key="t.name">
              <td class="name">{{ t.name }}</td>
              <td class="bar-col"><span class="inline-bar" :style="{ width: `${(t.calls / maxCalls) * 100}%` }" /></td>
              <td class="num">{{ fmt(t.calls) }}</td>
            </tr>
          </tbody>
        </table>
      </section>

      <section v-if="averages.length" class="page-section">
        <div class="page-section-h"><h3>{{ t('Averages') }}</h3></div>
        <dl class="kv">
          <template v-for="a in averages" :key="a.label">
            <dt :title="a.hint || undefined">{{ a.label }}</dt><dd>{{ a.value }}</dd>
          </template>
        </dl>
      </section>

      <details v-if="days.length" class="page-section page-details">
        <summary><h3>{{ t('Where the tokens went') }}</h3><span class="meta">{{ rangeName }}</span></summary>
        <p class="page-note">
          {{ attribution.requests
            ? t('{n} of {total} requests have saved attribution. Provider totals are authoritative; ~ marks character-based estimates. Cache reads are a subset of input and cannot be assigned to components.', { n: fmt(attribution.requests), total: fmt(attribution.totalRequests) })
            : t('No saved token attribution in this range. New requests record it; older prompts are not reconstructed.') }}
        </p>
        <template v-if="attribution.requests">
          <div v-for="s in attribution.sides" :key="s.side" class="composition">
            <h4>{{ s.side === 'input' ? t('Input') : t('Output') }} <span class="meta">{{ s.side === 'input' && s.cached ? t('{tokens} tokens over {reported}/{total} requests, {cached} cached', { tokens: fmt(s.total), reported: fmt(s.reported), total: fmt(attribution.requests), cached: fmt(s.cached) }) : t('{tokens} tokens over {reported}/{total} requests', { tokens: fmt(s.total), reported: fmt(s.reported), total: fmt(attribution.requests) }) }}</span></h4>
            <table class="data-table">
              <tbody>
                <tr v-for="(b, i) in s.list" :key="i">
                  <td>{{ label(b.category) }}</td>
                  <td class="bar-col"><span v-if="b.tokens > 0" class="inline-bar" :style="{ width: `${(b.tokens / s.max) * 100}%` }" /></td>
                  <td class="num">{{ b.source === 'provider' ? '' : '~' }}{{ fmt(b.tokens) }}</td>
                  <td class="num share">{{ s.complete && s.total > 0 ? pct(b.tokens / s.total) : '—' }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="s.negative" class="page-note">{{ t('Estimates exceed provider totals in some categories. The signed delta shows the difference; components have not been rescaled.') }}</p>
          </div>
          <div v-if="attribution.overhead.length" class="composition">
            <h4>{{ t('Tool and MCP overhead') }} <span class="meta">{{ t('estimated, by server') }}</span></h4>
            <table class="data-table">
              <tbody><tr v-for="[name, count] in attribution.overhead" :key="name"><td>{{ name }}</td><td class="num">~{{ fmt(count) }}</td></tr></tbody>
            </table>
          </div>
        </template>
      </details>

      <details v-if="stats?.rounds" class="page-section page-details" :open="(misses.prefix || 0) > 0">
        <summary><h3>{{ t('Cache misses') }}</h3><span class="meta">{{ judged ? t('{misses} of {total} comparable requests', { misses: fmt(missTotal), total: fmt(judged) }) : t('nothing to compare yet') }}</span></summary>
        <p v-if="!judged" class="page-note">{{ t('A chat needs two rounds from a provider that reports cache figures.') }}</p>
        <table v-else class="data-table">
          <thead><tr><th>{{ t('Reason') }}</th><th>{{ t('What it means') }}</th><th class="num">{{ t('Misses') }}</th></tr></thead>
          <tbody>
            <tr v-for="[key, text, hint] in MISS_LABELS" :key="key" :class="{ quiet: !misses[key] }">
              <td class="nowrap">{{ text }}</td><td class="muted">{{ hint }}</td><td class="num">{{ fmt(misses[key] || 0) }}</td>
            </tr>
          </tbody>
        </table>
      </details>
    </div>
  </section>
</template>

<style scoped>
.model-list { display: none; }
.model-table .name { min-width: 10rem; }
@container (max-width: 40rem) {
  .model-table { display: none; }
  .model-list { display: block; }
  .model-summary { padding: .875rem 0; }
  .model-summary + .model-summary { border-top: 1px solid var(--line); }
  .model-heading { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: .25rem .5rem; margin-bottom: .625rem; }
  .model-summary h4 { margin: 0; font-size: var(--fs-small); overflow-wrap: anywhere; }
  .model-summary dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .625rem 1rem; margin: 0; }
  .model-summary dt { font-size: var(--fs-meta); color: var(--muted); }
  .model-summary dd { margin: 0; font-size: var(--fs-small); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .data-table .bar-col { width: 24%; }
}
</style>
