<script setup lang="ts">
/**
 * Readable Deep Research report: version switcher, table of contents, safe
 * Markdown with clickable inline [n] citations, citation passage & badge
 * inspector (no confidence percentages), used vs read-but-not-used sources,
 * run statistics footer, and Copy as Markdown.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  ResearchBadge,
  ResearchEvidence,
  ResearchReport,
  ResearchRun,
  ResearchSource
} from '../../../../shared/research.ts';
import {
  BADGE_LABEL,
  formatDuration,
  hostOf,
  LIMIT_LABEL,
  prepareReportMarkdown,
  reportToMarkdown,
  safeHttpUrl
} from '../../core/research.ts';
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';
import Markdown from '../Markdown.vue';
import { t } from '../../i18n/i18n.ts';

const props = defineProps<{ run: ResearchRun }>();
const research = useResearch();

const selectedVersion = ref<number>(props.run.reports.at(-1)?.version ?? 1);
const tocOpen = ref(false);
const copied = ref(false);
const activeCiteNum = ref<number | null>(null);
const docRoot = ref<HTMLElement>();

type TocHeading = { id: string; text: string; level: number };
const headings = ref<TocHeading[]>([]);

watch(() => props.run.reports.length, () => {
  const latest = props.run.reports.at(-1);
  if (latest) selectedVersion.value = latest.version;
});

watch(() => props.run.id, () => {
  const latest = props.run.reports.at(-1);
  selectedVersion.value = latest?.version ?? 1;
  activeCiteNum.value = null;
  tocOpen.value = false;
});

const report = computed<ResearchReport | null>(() => {
  if (!props.run.reports.length) return null;
  return props.run.reports.find((r) => r.version === selectedVersion.value) ?? props.run.reports.at(-1) ?? null;
});

const sourceById = computed(() => new Map<string, ResearchSource>(props.run.sources.map((s) => [s.id, s])));
const evidenceById = computed(() => new Map<string, ResearchEvidence>(props.run.evidence.map((e) => [e.id, e])));

const preparedText = computed(() => {
  if (!report.value) return '';
  return prepareReportMarkdown(report.value.text, report.value.citations.length);
});

const usedSources = computed(() => {
  if (!report.value) return [];
  return report.value.usedSourceIds.map((id) => sourceById.value.get(id)).filter((s): s is ResearchSource => Boolean(s));
});

const unusedSources = computed(() => {
  if (!report.value) return [];
  return report.value.unusedSourceIds.map((id) => sourceById.value.get(id)).filter((s): s is ResearchSource => Boolean(s));
});

interface CitationDetail {
  num: number;
  evidence: ResearchEvidence | null;
  source: ResearchSource | null;
  badges: ResearchBadge[];
}

const activeCitation = computed<CitationDetail | null>(() => {
  const num = activeCiteNum.value;
  const rep = report.value;
  if (!num || !rep) return null;
  const evId = rep.citations[num - 1];
  const evidence = evId ? evidenceById.value.get(evId) ?? null : null;
  const source = evidence ? sourceById.value.get(evidence.sourceId) ?? null : null;
  const badgeSet = new Set<ResearchBadge>();
  for (const claim of rep.claims) {
    if (claim.citations.includes(num)) {
      for (const b of claim.badges) badgeSet.add(b);
    }
  }
  if (source?.primary) badgeSet.add('primary');
  if (source?.abstractOnly) badgeSet.add('abstract_only');
  return { num, evidence, source, badges: [...badgeSet] };
});

function scanHeadings() {
  const el = docRoot.value;
  if (!el) { headings.value = []; return; }
  const found: TocHeading[] = [];
  const nodes = el.querySelectorAll<HTMLElement>('h1, h2, h3, h4');
  nodes.forEach((h, i) => {
    const id = `res-h-${props.run.id}-${selectedVersion.value}-${i}`;
    h.id = id;
    const text = h.textContent?.trim() ?? '';
    if (text) found.push({ id, text, level: Number(h.tagName.slice(1)) });
  });
  headings.value = found;
}

watch([preparedText, selectedVersion], () => {
  activeCiteNum.value = null;
  nextTick(scanHeadings);
}, { immediate: true });

onMounted(() => nextTick(scanHeadings));

function jumpToHeading(id: string) {
  const el = document.getElementById(id);
  el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  tocOpen.value = false;
}

function onCite(num: number) {
  activeCiteNum.value = activeCiteNum.value === num ? null : num;
}

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && activeCiteNum.value !== null) {
    e.preventDefault();
    e.stopPropagation();
    activeCiteNum.value = null;
  }
}

onMounted(() => document.addEventListener('keydown', onKey, true));
onBeforeUnmount(() => document.removeEventListener('keydown', onKey, true));

async function copyMarkdown() {
  if (!report.value) return;
  try {
    await navigator.clipboard.writeText(reportToMarkdown(report.value, props.run.sources));
    copied.value = true;
    window.setTimeout(() => { copied.value = false; }, 1800);
  } catch { /* clipboard unavailable */ }
}
</script>

<template>
  <div v-if="report" class="res-report">
    <!-- Toolbar: version switcher, TOC, Copy Markdown, Follow up -->
    <div class="res-report-bar">
      <div v-if="run.reports.length > 1" class="res-versions" role="group" :aria-label="t('Report version')">
        <button v-for="r in run.reports" :key="r.version" type="button"
                :class="{ active: r.version === report.version }"
                :aria-pressed="r.version === report.version"
                @click="selectedVersion = r.version">
          v{{ r.version }}
        </button>
      </div>
      <button v-if="headings.length" type="button" class="res-bar-btn" :aria-expanded="tocOpen" @click="tocOpen = !tocOpen">
        <Icon name="toc" size=".95rem" /><span>{{ t('Contents') }}</span>
      </button>
      <span class="grow" />
      <button type="button" class="res-bar-btn" @click="copyMarkdown">
        <Icon :name="copied ? 'check' : 'copy'" size=".95rem" />
        <span aria-live="polite">{{ copied ? t('Copied') : t('Copy Markdown') }}</span>
      </button>
      <button type="button" class="res-bar-btn" @click="research.beginFollowUp(run.id)">
        <span>{{ t('Follow up') }}</span>
      </button>
    </div>

    <!-- Collapsible Table of Contents -->
    <nav v-if="tocOpen && headings.length" class="res-toc" :aria-label="t('Table of contents')">
      <ul>
        <li v-for="h in headings" :key="h.id" :class="`lvl-${h.level}`">
          <button type="button" @click="jumpToHeading(h.id)">{{ h.text }}</button>
        </li>
      </ul>
    </nav>

    <!-- Not found banner -->
    <div v-if="report.notFound" class="res-banner">
      <strong>{{ t('Could not find a definitive answer') }}</strong>
      <p v-if="report.queries.length">{{ t('Searched: {queries}', { queries: report.queries.join(' · ') }) }}</p>
    </div>

    <!-- Limit reached banner -->
    <div v-if="report.limit" class="res-banner">
      <p>{{ LIMIT_LABEL[report.limit] }}.</p>
    </div>

    <!-- Audit issues (if any remain after correction) -->
    <details v-if="report.issues.length" class="res-issues">
      <summary>{{ t('Verification notes ({count})', { count: report.issues.length }) }}</summary>
      <ul>
        <li v-for="(issue, i) in report.issues" :key="i">{{ issue }}</li>
      </ul>
    </details>

    <!-- Main report document (safe Markdown renderer with clickable [n] citations) -->
    <div ref="docRoot" class="res-report-doc">
      <Markdown :text="preparedText" @research-cite="onCite" />
    </div>

    <!-- Citation inspector (exact passage, metadata, badges, safe link) -->
    <Transition name="res-cite-pop">
      <aside v-if="activeCitation" class="res-cite-card" :aria-label="t('Citation details')">
        <header class="res-cite-head">
          <span class="res-cite-num">[{{ activeCitation.num }}]</span>
          <div class="res-cite-badges">
            <span v-for="b in activeCitation.badges" :key="b" class="res-badge" :class="`is-${b}`">{{ BADGE_LABEL[b] }}</span>
          </div>
          <button type="button" class="icon-btn" :aria-label="t('Close citation')" @click="activeCiteNum = null">
            <Icon name="x" size="1rem" />
          </button>
        </header>

        <blockquote v-if="activeCitation.evidence?.passage" class="res-cite-passage">
          {{ activeCitation.evidence.passage }}
        </blockquote>

        <p v-if="activeCitation.evidence?.claim" class="res-cite-claim">
          <span class="res-stance" :class="activeCitation.evidence.stance">{{ activeCitation.evidence.stance === 'contradicts' ? t('Contradicts') : t('Supports') }}</span>
          {{ activeCitation.evidence.claim }}
        </p>

        <div v-if="activeCitation.source" class="res-cite-source">
          <a v-if="safeHttpUrl(activeCitation.source.url)" :href="safeHttpUrl(activeCitation.source.url)!" target="_blank" rel="noopener noreferrer" class="res-source-link">
            <span>{{ activeCitation.source.title || hostOf(activeCitation.source.url) || activeCitation.source.url }}</span>
            <Icon name="external" size=".85rem" />
          </a>
          <span v-else class="res-source-title">{{ activeCitation.source.title || activeCitation.source.url }}</span>
          <div class="res-source-meta">
            <span v-if="activeCitation.source.venue || hostOf(activeCitation.source.url)">{{ activeCitation.source.venue || hostOf(activeCitation.source.url) }}</span>
            <span v-if="activeCitation.source.publishedAt">{{ activeCitation.source.publishedAt }}</span>
            <span v-if="activeCitation.evidence?.page">{{ t('Page {n}', { n: activeCitation.evidence.page }) }}</span>
            <span v-if="activeCitation.source.doi">DOI: {{ activeCitation.source.doi }}</span>
          </div>
        </div>
        <p v-else class="res-meta">{{ t('Source details unavailable.') }}</p>
      </aside>
    </Transition>

    <!-- Used sources -->
    <section v-if="usedSources.length" class="res-section res-sources-block">
      <h3 class="res-section-title">{{ t('Sources ({count})', { count: usedSources.length }) }}</h3>
      <ol class="res-source-list is-ordered">
        <li v-for="src in usedSources" :key="src.id" class="res-source-row">
          <div class="res-source-main">
            <a v-if="safeHttpUrl(src.url)" :href="safeHttpUrl(src.url)!" target="_blank" rel="noopener noreferrer" class="res-source-link">
              <span>{{ src.title || hostOf(src.url) || src.url }}</span>
              <Icon name="external" size=".85rem" />
            </a>
            <span v-else class="res-source-title">{{ src.title || src.url }}</span>
            <div class="res-source-meta">
              <span v-if="src.venue || hostOf(src.url)">{{ src.venue || hostOf(src.url) }}</span>
              <span v-if="src.publishedAt">{{ src.publishedAt }}</span>
              <span v-if="src.primary" class="res-badge is-primary">{{ t('Primary source') }}</span>
              <span v-if="src.abstractOnly" class="res-badge is-abstract_only">{{ t('Abstract only') }}</span>
              <span v-if="src.isPreprint" class="res-badge">{{ t('Preprint') }}</span>
            </div>
          </div>
        </li>
      </ol>
    </section>

    <!-- Read but not used -->
    <details v-if="unusedSources.length" class="res-section res-unused">
      <summary class="res-section-title">{{ t('Read but not used ({count})', { count: unusedSources.length }) }}</summary>
      <ul class="res-source-list">
        <li v-for="src in unusedSources" :key="src.id" class="res-source-row">
          <div class="res-source-main">
            <a v-if="safeHttpUrl(src.url)" :href="safeHttpUrl(src.url)!" target="_blank" rel="noopener noreferrer" class="res-source-link">
              <span>{{ src.title || hostOf(src.url) || src.url }}</span>
              <Icon name="external" size=".85rem" />
            </a>
            <span v-else class="res-source-title">{{ src.title || src.url }}</span>
            <div class="res-source-meta">
              <span v-if="src.venue || hostOf(src.url)">{{ src.venue || hostOf(src.url) }}</span>
              <span v-if="src.publishedAt">{{ src.publishedAt }}</span>
            </div>
          </div>
        </li>
      </ul>
    </details>

    <!-- Run statistics footer -->
    <footer class="res-report-foot">
      <span>{{ t('Duration: {duration}', { duration: formatDuration(report.counters.elapsedMs) }) }}</span>
      <span>{{ t('Searches: {count}', { count: report.counters.searches }) }}</span>
      <span>{{ t('Pages read: {count}', { count: report.counters.pages }) }}</span>
    </footer>
  </div>
</template>
