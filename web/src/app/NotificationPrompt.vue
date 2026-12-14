<script setup lang="ts">
/**
 * Offers notifications as an answer is being written. The browser's own question
 * follows only a yes here. Put off, the offer returns some days later, unless
 * "Don't ask again" was ticked with "Not now".
 */
import { ref, watch } from 'vue';
import { t } from '../i18n/i18n.ts';
import { enablePush, browserPush } from '../core/push.ts';
import { useChat } from '../stores/chat.ts';
import Modal from '../ui/Modal.vue';

// Holds when to ask next (ms since the epoch), or NEVER.
const NEXT_KEY = 'tinywebui.notifications.ask';
const NEVER = 'never';
const SNOOZE_MS = 5 * 24 * 60 * 60 * 1000;

const chat = useChat();
const open = ref(false);
const busy = ref(false);
const error = ref('');
const never = ref(false);

function due(): boolean {
  try {
    const next = localStorage.getItem(NEXT_KEY);
    return next !== NEVER && Date.now() >= Number(next ?? 0);
  } catch { return false; /* storage blocked: an answer could not be remembered */ }
}

watch(() => chat.busy, (running) => {
  if (!running || open.value || chat.temporary || !browserPush || Notification.permission !== 'default' || !due()) return;
  never.value = false;
  error.value = '';
  open.value = true;
});

function close(forGood = false) {
  if (busy.value) return;
  open.value = false;
  try { localStorage.setItem(NEXT_KEY, forGood ? NEVER : String(Date.now() + SNOOZE_MS)); } catch { /* as above */ }
}

async function accept() {
  busy.value = true;
  error.value = '';
  try {
    await enablePush();
    busy.value = false;
    close();
  } catch (err) {
    busy.value = false;
    error.value = (err as Error).message;
  }
}
</script>

<template>
  <Modal v-if="open" labelledby="notifyTitle" :title="t('Notify you when the answer is ready?')" icon="bell" @close="close()">
    <form class="modal-body" @submit.prevent="accept">
      <label class="choice"><input v-model="never" type="checkbox" :disabled="busy"><span>{{ t("Don't ask again") }}</span></label>
      <div v-if="error" class="organize-error" role="alert">{{ error }}</div>
      <div class="dialog-actions">
        <button type="button" :disabled="busy" @click="close(never)">{{ t('Not now') }}</button>
        <button type="submit" class="primary" :disabled="busy">{{ t('Turn on') }}</button>
      </div>
    </form>
  </Modal>
</template>
