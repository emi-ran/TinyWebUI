<script setup lang="ts">
/** The admins' inbox: what people sent, newest first. Opening one marks it read for every admin. */
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { useFeedback } from '../../stores/feedback.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import Icon from '../../ui/Icon.vue';
import Select from '../../ui/Select.vue';
import Modal from '../../ui/Modal.vue';
import type { FeedbackItem, FeedbackReply, FeedbackUnreadReply } from '../../../../shared/feedback.ts';

const feedback = useFeedback();
const items = ref<FeedbackItem[]>([]);
const loaded = ref(false);
const error = ref('');
const openId = ref<string | null>(null);
const zoomed = ref<string | null>(null);
const filter = ref<'all' | 'bug' | 'request'>('all');
const shown = computed(() => items.value.filter((i) => filter.value === 'all' || i.kind === filter.value));

const imageUrl = (id: string) => `/api/admin/feedback/images/${encodeURIComponent(id)}`;
const when = (at: number) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(at);
const sender = (item: FeedbackItem) => item.from || item.email || t('Unknown');
const kindName = (item: FeedbackItem) => (item.kind === 'bug' ? t('Bug') : t('Request'));

async function load() {
  error.value = '';
  try {
    const out = await api.get<FeedbackReply>('/api/admin/feedback');
    items.value = out.items;
    feedback.unread = out.unread;
    loaded.value = true;
  } catch (err) { error.value = (err as Error).message; }
}

async function toggle(item: FeedbackItem) {
  openId.value = openId.value === item.id ? null : item.id;
  if (openId.value !== item.id || !item.unread) return;
  try {
    feedback.unread = (await api.post<FeedbackUnreadReply>(`/api/admin/feedback/${encodeURIComponent(item.id)}/read`, {})).unread;
    item.unread = false;
  } catch (err) { error.value = (err as Error).message; }
}

async function remove(item: FeedbackItem) {
  if (!window.confirm(t('Delete this feedback?'))) return;
  try {
    feedback.unread = (await api.del<FeedbackUnreadReply>(`/api/admin/feedback/${encodeURIComponent(item.id)}`)).unread;
    items.value = items.value.filter((i) => i.id !== item.id);
  } catch (err) { error.value = (err as Error).message; }
}

const { isOpen } = usePanel(PANEL.FEEDBACK, { onOpen: () => { openId.value = null; return load(); } });
</script>

<template>
  <section id="feedback" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Feedback')">
    <div class="panel-head"><h2>{{ t('Feedback') }}</h2></div>
    <div class="page-body">
      <div v-if="items.length" class="page-toolbar">
        <Select v-model="filter" :aria-label="t('Kind')">
          <option value="all">{{ t('All') }}</option>
          <option value="bug">{{ t('Bug') }}</option>
          <option value="request">{{ t('Request') }}</option>
        </Select>
      </div>
      <p v-if="error" class="page-error" role="alert">{{ error }}</p>
      <p v-if="loaded && !shown.length" class="page-empty">{{ t('No feedback yet.') }}</p>

      <ul class="feedback-list">
        <li v-for="item in shown" :key="item.id" :class="{ unread: item.unread, open: openId === item.id }">
          <button type="button" class="feedback-row" :aria-expanded="openId === item.id" @click="toggle(item)">
            <span v-if="item.unread" class="red-dot" role="img" :aria-label="t('Unread')" />
            <span class="feedback-kind" :class="item.kind">{{ kindName(item) }}</span>
            <span class="feedback-line">{{ item.text }}</span>
            <span class="feedback-meta">
              <Icon v-if="item.images.length" name="image" size=".875rem" />
              {{ sender(item) }} · {{ when(item.createdAt) }}
            </span>
          </button>
          <div v-if="openId === item.id" class="feedback-detail">
            <p class="feedback-text">{{ item.text }}</p>
            <div v-if="item.images.length" class="feedback-images">
              <button v-for="(id, i) in item.images" :key="id" type="button" @click="zoomed = id">
                <img :src="imageUrl(id)" :alt="t('Screenshot {number}', { number: i + 1 })" loading="lazy">
              </button>
            </div>
            <div class="feedback-actions">
              <span v-if="item.email && item.from" class="feedback-meta">{{ item.email }}</span>
              <button type="button" class="link danger" @click="remove(item)">{{ t('Delete') }}</button>
            </div>
          </div>
        </li>
      </ul>
    </div>
    <Modal v-if="zoomed" labelledby="feedbackShotTitle" :title="t('Screenshot')" icon="image" @close="zoomed = null">
      <div class="modal-body feedback-zoom">
        <img :src="imageUrl(zoomed)" :alt="t('Screenshot')">
        <div class="dialog-actions"><button type="button" class="primary" @click="zoomed = null">{{ t('Close') }}</button></div>
      </div>
    </Modal>
  </section>
</template>
