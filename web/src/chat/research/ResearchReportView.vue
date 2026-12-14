<script setup lang="ts">
/**
 * Reading view of a Deep Research report: title, sections, numbered source
 * chips that open the quoted passage in a bottom sheet, then the sources.
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { ResearchRun, ResearchSource } from '../../../../shared/research.ts';
import { citedReport, formatDuration, hostOf, reportToMarkdown, safeHttpUrl } from '../../core/research.ts';
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ run: ResearchRun }>();
const research = useResearch();

const version = ref(props.run.reports.at(-1)?.version ?? 1);
const open = ref<{ claim: number; num: number } | null>(null);
const copied = ref(false);

watch(() => [props.run.id, props.run.reports.length], () => {
  version.value = props.run.reports.at(-1)?.version ?? 1;
});
watch([() => props.run.id, version], () => { open.value = null; });

const report = computed(() => props.run.reports.find((r) => r.version === version.value) ?? props.run.reports.at(-1) ?? null);
const cited = computed(() => report.value ? citedReport(report.value, props.run) : { claims: [], sources: [] });
const unused = computed(() => props.run.sources.filter((s) => !cited.value.sources.includes(s)));

const meta = computed(() => {
  const count = cited.value.sources.length;
  return [
    count === 1 ? t('{count} source', { count }) : t('{count} sources', { count }),
    report.value ? formatDuration(report.value.counters.elapsedMs) : '',
    props.run.mode === 'deep' ? t('Deep') : t('Standard')
  ].filter(Boolean).join(' · ');
});

const notes = computed(() => {
  const r = report.value;
  if (!r) return [];
  const out: string[] = [];
  if (r.limit === 'tokens') out.push(t('The token budget ran out, so this report may be shorter than usual.'));
  if (r.unverified) out.push(t('The sources could not be fully cross-checked.'));
  if (r.omitted) out.push(t('Statements left out because their sources did not support them: {count}', { count: r.omitted }));
  return out;
});

const detail = computed(() => {
  if (!open.value) return null;
  const ref = cited.value.claims[open.value.claim]?.refs.find((r) => r.num === open.value!.num);
  const source = cited.value.sources[open.value.num - 1];
  return ref && source ? { num: ref.num, source, evidence: ref.evidence } : null;
});

function toggle(claim: number, num: number) {
  open.value = open.value?.claim === claim && open.value.num === num ? null : { claim, num };
}

const origin = (s: ResearchSource) => [s.venue || hostOf(s.url), s.publishedAt?.slice(0, 10)].filter(Boolean).join(' · ');

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) {
    e.preventDefault();
    e.stopPropagation();
    open.value = null;
  }
}
onMounted(() => document.addEventListener('keydown', onKey, true));
onBeforeUnmount(() => document.removeEventListener('keydown', onKey, true));

async function copyMarkdown() {
  if (!report.value) return;
  try {
    await navigator.clipboard.writeText(reportToMarkdown(report.value, props.run));
    copied.value = true;
    window.setTimeout(() => { copied.value = false; }, 1800);
  } catch { /* clipboard unavailable */ }
}
</script>

<template>
  <div v-if="report" class="res-report">
    <header class="res-doc-head">
      <h1>{{ report.question }}</h1>
      <p class="res-meta">{{ meta }}</p>
      <div v-if="run.reports.length > 1" class="res-versions" role="group" :aria-label="t('Report version')">
        <button v-for="r in run.reports" :key="r.version" type="button"
                :class="{ active: r.version === report.version }" :aria-pressed="r.version === report.version"
                @click="version = r.version">v{{ r.version }}</button>
      </div>
    </header>

    <div v-if="report.notFound" class="res-banner">
      <strong>{{ t('Could not find a definitive answer') }}</strong>
      <p v-if="report.queries.length">{{ t('Searched: {queries}', { queries: report.queries.join(' · ') }) }}</p>
    </div>

    <article v-else class="res-doc">
      <template v-for="(claim, i) in cited.claims" :key="i">
        <h2 v-if="claim.section && claim.section !== cited.claims[i - 1]?.section">{{ claim.section }}</h2>
        <p>
          {{ claim.text }}
          <span class="res-refs">
            <button v-for="r in claim.refs" :key="r.num" type="button" class="res-ref"
                    :class="{ active: open?.claim === i && open.num === r.num }"
                    :aria-expanded="open?.claim === i && open.num === r.num"
                    :aria-label="t('View source {n}', { n: r.num })" @click="toggle(i, r.num)">{{ r.num }}</button>
          </span>
        </p>
      </template>
    </article>

    <p v-for="note in notes" :key="note" class="res-note">{{ note }}</p>

    <div class="res-doc-actions">
      <button type="button" class="primary" @click="research.beginFollowUp(run.id)">{{ t('Follow up') }}</button>
      <button type="button" class="res-bar-btn" @click="copyMarkdown">
        <Icon :name="copied ? 'check' : 'copy'" size=".95rem" />
        <span aria-live="polite">{{ copied ? t('Copied') : t('Copy') }}</span>
      </button>
    </div>

    <section v-if="cited.sources.length" class="res-section res-sources-block">
      <h3 class="res-section-title">{{ t('Sources') }}</h3>
      <ol class="res-source-list">
        <li v-for="(src, i) in cited.sources" :key="src.id">
          <component :is="safeHttpUrl(src.url) ? 'a' : 'span'" class="res-src" :href="safeHttpUrl(src.url) ?? undefined"
                     target="_blank" rel="noopener noreferrer">
            <span class="res-src-num">{{ i + 1 }}</span>
            <span class="res-src-body">
              <span class="res-src-title">{{ src.title || hostOf(src.url) || src.url }}</span>
              <span class="res-src-origin">{{ origin(src) }}</span>
            </span>
            <Icon name="external" size=".9rem" />
          </component>
        </li>
      </ol>
    </section>

    <details v-if="unused.length" class="res-section res-unused">
      <summary>{{ t('Read but not used ({count})', { count: unused.length }) }}</summary>
      <ul class="res-source-list">
        <li v-for="src in unused" :key="src.id">
          <component :is="safeHttpUrl(src.url) ? 'a' : 'span'" class="res-src" :href="safeHttpUrl(src.url) ?? undefined"
                     target="_blank" rel="noopener noreferrer">
            <span class="res-src-body">
              <span class="res-src-title">{{ src.title || hostOf(src.url) || src.url }}</span>
              <span class="res-src-origin">{{ origin(src) }}</span>
            </span>
          </component>
        </li>
      </ul>
    </details>

    <Transition name="res-sheet">
      <aside v-if="detail" class="res-sheet" :aria-label="t('Citation details')">
        <header>
          <span class="res-src-num">{{ detail.num }}</span>
          <span class="res-src-body">
            <span class="res-src-title">{{ detail.source.title || hostOf(detail.source.url) }}</span>
            <span class="res-src-origin">{{ origin(detail.source) }}</span>
          </span>
          <button type="button" class="icon-btn" :aria-label="t('Close citation')" @click="open = null"><Icon name="x" size="1rem" /></button>
        </header>
        <div class="res-quotes">
          <blockquote v-for="e in detail.evidence" :key="e.id">{{ e.passage }}</blockquote>
        </div>
        <a v-if="safeHttpUrl(detail.source.url)" class="res-sheet-open" :href="safeHttpUrl(detail.source.url)!"
           target="_blank" rel="noopener noreferrer">
          <span>{{ t('Open source') }}</span><Icon name="external" size=".9rem" />
        </a>
      </aside>
    </Transition>
  </div>
</template>
