<script setup lang="ts">
/**
 * Messages sent while a turn runs. Steering lands at the next safe point
 * inside the run; a follow-up starts its own turn once the run is done. The
 * server owns that queue -- this draws it. Held messages are the page's own:
 * they go nowhere until their send is clicked.
 *
 * On a phone a stack of them would push the conversation off the screen, so
 * more than one folds into a single "N queued" row until it is opened.
 */
import { computed, ref } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { useAttachments } from '../../stores/attachments.ts';
import { isAttachmentOnly } from '../../../../shared/attachment_only.ts';
import type { QueueItem } from '../../model/turn_model.ts';
import { useUi } from '../../stores/ui.ts';
import Icon from '../../ui/Icon.vue';
import { stripStudyMarker } from '../../../../shared/study_results.ts';
import { t } from '../../i18n/i18n.ts';

const chat = useChat();
const ui = useUi();
const attachments = useAttachments();
const removing = ref(new Set<string>());
const expanded = ref(false);

const count = computed(() => chat.model.queue.length + chat.heldHere.length);
const folds = computed(() => ui.narrow && count.value > 1);
const shown = computed(() => !folds.value || expanded.value);

/** A message of files alone is named by them, not by the words sent in their place. */
function textOf(q: QueueItem): string {
  if (!isAttachmentOnly(q.content)) return stripStudyMarker(q.content);
  const names = (q.documentIds || []).map((id) => attachments.chatDocuments.find((d) => d.id === id)?.filename);
  return [...names, ...(q.images || []).map((i) => i.filename)].map((n) => n || t('Attachment')).join(', ');
}

async function drop(id: string, item: Parameters<typeof chat.removeQueued>[0]) {
  removing.value.add(id);
  await chat.removeQueued(item);
  removing.value.delete(id);
}
</script>

<template>
  <div v-if="count" id="queue" class="queue">
    <button v-if="folds" type="button" class="queue-fold" :aria-expanded="expanded" aria-controls="queue-items" @click="expanded = !expanded">
      <span>{{ t('{count} queued', { count }) }}</span><Icon class="chev" name="chevronDown" size="1rem" />
    </button>
    <div v-show="shown" id="queue-items" class="queue-items">
      <div v-for="h in chat.heldHere" :key="h.id" class="queued held">
        <span class="queued-kind" :title="t('Waits here until you send it')">{{ t('held') }}</span>
        <span class="queued-text">{{ stripStudyMarker(h.content) }}</span>
        <button type="button" class="queued-send" :aria-label="t('Send held message')" @click="chat.sendHeld(h)">{{ t('Send') }}</button>
        <button type="button" class="queued-drop" :aria-label="t('Remove held message')" @click="chat.dropHeld(h)">×</button>
      </div>
      <div v-for="q in chat.model.queue" :key="q.id" class="queued" :class="q.kind">
        <span class="queued-kind" :title="q.kind === 'steer' ? t('Delivered at the next suitable point: once the running tools finish, or the answer being written ends') : t('Sent as a new message once this turn is done')">
          {{ q.kind === 'steer' ? t('next step') : t('after this') }}
        </span>
        <span class="queued-text">{{ textOf(q) }}</span>
        <button type="button" class="queued-drop" :aria-label="t('Remove queued message')" :disabled="removing.has(q.id)" @click="drop(q.id, q)">×</button>
      </div>
    </div>
  </div>
</template>
