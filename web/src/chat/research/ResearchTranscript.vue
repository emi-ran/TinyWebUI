<script setup lang="ts">
/**
 * Deep Research items rendered inside the chat transcript: runs for this chat,
 * pending simple-question triage, daily quota notice, and inline errors.
 */
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';
import ResearchCard from './ResearchCard.vue';

const research = useResearch();

function switchToRegularChat() {
  research.toggleEnabled(false);
  research.clearErrors();
}
</script>

<template>
  <div v-if="research.hasContent || research.error" class="res-transcript">
    <ResearchCard v-for="run in research.runs" :key="run.id" :run="run" />

    <!-- Simple-question triage card -->
    <article v-if="research.triage" class="res-card is-triage">
      <header class="res-card-head">
        <span class="res-card-icon" aria-hidden="true"><Icon name="research" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>{{ research.triage.question }}</h3>
          <p class="res-meta">This looks like a quick question.</p>
        </div>
        <button type="button" class="icon-btn" aria-label="Dismiss" @click="research.dismissTriage()"><Icon name="x" size="1rem" /></button>
      </header>
      <div class="res-card-actions">
        <button type="button" class="primary" :disabled="research.submitting" @click="research.answerQuickly()">Answer quickly</button>
        <button type="button" :disabled="research.submitting" @click="research.researchAnyway()">Research anyway</button>
      </div>
    </article>

    <!-- Daily quota reached -->
    <article v-if="research.quotaError" class="res-card is-quota" role="alert">
      <header class="res-card-head">
        <span class="res-card-icon is-warn" aria-hidden="true"><Icon name="alert" size="1.125rem" /></span>
        <div class="res-card-titles">
          <h3>Daily Deep Research limit reached</h3>
          <p class="res-meta">{{ research.quotaError }}</p>
        </div>
        <button type="button" class="icon-btn" aria-label="Dismiss" @click="research.clearErrors()"><Icon name="x" size="1rem" /></button>
      </header>
      <div class="res-card-actions">
        <button type="button" class="primary" @click="switchToRegularChat">Use regular chat</button>
        <button type="button" @click="research.clearErrors()">Dismiss</button>
      </div>
    </article>

    <!-- General error -->
    <div v-if="research.error" class="res-error-bar" role="alert">
      <span>{{ research.error }}</span>
      <button type="button" class="icon-btn" aria-label="Dismiss error" @click="research.clearErrors()"><Icon name="x" size="1rem" /></button>
    </div>
  </div>
</template>
