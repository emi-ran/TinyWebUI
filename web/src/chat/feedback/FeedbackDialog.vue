<script setup lang="ts">
/** Sends the admins a bug report or a request, with screenshots picked or pasted. */
import { ref } from 'vue';
import { api } from '../../core/api.ts';
import { processImageWithFallback } from '../../core/image_processing.ts';
import { t } from '../../i18n/i18n.ts';
import Icon from '../../ui/Icon.vue';
import Modal from '../../ui/Modal.vue';
import {
  FEEDBACK_IMAGE_BYTES, FEEDBACK_IMAGE_TYPES, FEEDBACK_IMAGES_MAX, FEEDBACK_TEXT_MAX, type FeedbackKind
} from '../../../../shared/feedback.ts';

const emit = defineEmits<{ close: [], sent: [] }>();

const kind = ref<FeedbackKind>('bug');
const text = ref('');
const shots = ref<{ url: string }[]>([]);
const error = ref('');
const reading = ref(false);
const sending = ref(false);
const sent = ref(false);
const picker = ref<HTMLInputElement>();

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** A screenshot the server takes: a still picture of an allowed type, small enough. */
async function shrink(file: File): Promise<Blob> {
  const blob = await processImageWithFallback(file);
  if (blob.size <= FEEDBACK_IMAGE_BYTES && (FEEDBACK_IMAGE_TYPES as readonly string[]).includes(blob.type)) return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!jpeg || jpeg.size > FEEDBACK_IMAGE_BYTES) throw new Error(t('That picture is too large.'));
    return jpeg;
  } finally { bitmap.close(); }
}

async function add(files: File[]) {
  if (!files.length || reading.value) return;
  error.value = '';
  reading.value = true;
  try {
    for (const file of files) {
      if (shots.value.length >= FEEDBACK_IMAGES_MAX) {
        error.value = t('Up to {count} screenshots.', { count: FEEDBACK_IMAGES_MAX });
        break;
      }
      shots.value.push({ url: await dataUrl(await shrink(file)) });
    }
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    reading.value = false;
  }
}

function onPick() {
  const input = picker.value!;
  void add([...input.files ?? []]);
  input.value = '';
}
function onPaste(e: ClipboardEvent) {
  const files = [...e.clipboardData?.files ?? []].filter((f) => f.type.startsWith('image/'));
  if (!files.length) return;
  e.preventDefault();
  void add(files);
}

async function send() {
  if (!text.value.trim() || sending.value || reading.value) return;
  error.value = '';
  sending.value = true;
  try {
    await api.post('/api/feedback', { kind: kind.value, text: text.value.trim(), images: shots.value.map((s) => s.url.slice(s.url.indexOf(',') + 1)) });
    sent.value = true;
    emit('sent');
  } catch (err) {
    error.value = (err as Error).message;
  } finally {
    sending.value = false;
  }
}
</script>

<template>
  <Modal id="feedbackDialog" labelledby="feedbackDialogTitle" :title="t('Send feedback')" icon="feedback" @close="emit('close')">
    <div v-if="sent" class="modal-body">
      <p class="feedback-sent" role="status">{{ t('Sent. Thank you!') }}</p>
      <div class="dialog-actions"><button type="button" class="primary" @click="emit('close')">{{ t('Close') }}</button></div>
    </div>
    <form v-else class="modal-body" @submit.prevent="send" @paste="onPaste">
      <div class="feedback-kinds" role="radiogroup" :aria-label="t('Kind')">
        <label :class="{ on: kind === 'bug' }"><input v-model="kind" type="radio" value="bug">{{ t('Bug') }}</label>
        <label :class="{ on: kind === 'request' }"><input v-model="kind" type="radio" value="request">{{ t('Request') }}</label>
      </div>
      <textarea v-model="text" rows="5" :maxlength="FEEDBACK_TEXT_MAX" required
                :aria-label="t('Message')" :placeholder="kind === 'bug' ? t('What went wrong?') : t('What would you like?')" />
      <div class="feedback-shots">
        <figure v-for="(shot, i) in shots" :key="shot.url">
          <img :src="shot.url" :alt="t('Screenshot {number}', { number: i + 1 })">
          <button type="button" class="icon-btn" :aria-label="t('Remove screenshot')" :title="t('Remove screenshot')" @click="shots.splice(i, 1)">
            <Icon name="x" size=".875rem" />
          </button>
        </figure>
        <button v-if="shots.length < FEEDBACK_IMAGES_MAX" type="button" class="feedback-add" :disabled="reading" @click="picker?.click()">
          <Icon name="paperclip" /><span>{{ reading ? t('Adding…') : t('Add screenshot') }}</span>
        </button>
        <input ref="picker" type="file" accept="image/*" multiple hidden @change="onPick">
      </div>
      <p v-if="error" class="page-error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" @click="emit('close')">{{ t('Cancel') }}</button>
        <button type="submit" class="primary" :disabled="!text.trim() || sending || reading">{{ sending ? t('Sending…') : t('Send') }}</button>
      </div>
    </form>
  </Modal>
</template>
