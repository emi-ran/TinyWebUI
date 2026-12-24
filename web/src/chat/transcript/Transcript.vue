<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { useChat } from '../../stores/chat.ts';
import { useStickToBottom } from './stick_to_bottom.ts';
import UserMessage from './UserMessage.vue';
import AutomationRun from './AutomationRun.vue';
import AssistantTurn from './AssistantTurn.vue';
import Markdown from '../Markdown.vue';
import HistoryDialog from './HistoryDialog.vue';
import { questionSeqs } from '../../model/turn_model.ts';
import Icon from '../../ui/Icon.vue';
import { useLive } from '../../stores/live.ts';
import { useResearch } from '../../stores/research.ts';
import ResearchTranscript from '../research/ResearchTranscript.vue';
import { t } from '../../i18n/i18n.ts';

const chat = useChat();
const live = useLive();
const research = useResearch();
const log = ref<HTMLElement>();
const wrap = ref<HTMLElement>();
const { pinned, pin, hold, keepPlace } = useStickToBottom(log, wrap);
// Which stored question each answer belongs to: edit, delete and fork name it.
const seqs = computed(() => questionSeqs(chat.model));

/**
 * A selection that ends at a block's edge carries the block break with it, so
 * a pasted line came with empty lines around it. Whitespace at either end of
 * what is copied is never wanted; the text is put on the clipboard without it.
 * Only when there is some to drop: otherwise the browser's own copy (with its
 * formatting) stands.
 */
function trimCopy(e: ClipboardEvent) {
  const text = window.getSelection()?.toString() ?? '';
  const trimmed = text.trim();
  if (!trimmed || trimmed === text || !e.clipboardData) return;
  e.clipboardData.setData('text/plain', trimmed);
  e.preventDefault();
}

// A chat switch always lands on the newest message, whatever the chat before
// it was scrolled to; so does sending, which is a clear "show me the reply".
// A call re-reads the chat after every sentence, which must not move a reader who scrolled up.
// The same chat reloaded in place (a dropped connection, a run started elsewhere) keeps a reader's place as well.
watch(() => chat.model, (m, before) => {
  if (live.active) return;
  if (m.chat.id && m.chat.id === before.chat.id && hold()) nextTick(keepPlace);
  else nextTick(pin);
});
watch(() => chat.landTick, () => nextTick(pin));
watch(() => live.lines.length, (n, before) => { if (n > before && live.lines.at(-1)?.role === 'user') pin(); });
watch(() => chat.model.items.length, (n, before) => {
  const last = chat.model.items[n - 1];
  if (n > before && last?.kind === 'user') pin();
});

defineExpose({ log });
</script>

<template>
  <!-- One box for the transcript and its pill, so the pill sits just above the composer however tall a queue or task card makes it. -->
  <div class="log-area">
    <div id="log" ref="log" :class="{ loading: chat.loading }" :aria-busy="chat.loading ? 'true' : undefined" @copy="trimCopy">
      <div id="wrap" ref="wrap" class="wrap">
        <template v-for="item in chat.model.items" :key="item.id">
          <UserMessage v-if="item.kind === 'user'" :item="item" />
          <div v-else-if="item.kind === 'voice-request'" class="voice-request"><Icon name="mic" size="1rem" /><span>{{ t('Voice request: {text}', { text: item.text }) }}</span></div>
          <AutomationRun v-else-if="item.kind === 'automation'" :origin="item.origin" />
          <AssistantTurn v-else-if="item.kind === 'turn'" :turn="item" :question-seq="seqs.get(item.id) ?? null" />
          <div v-else class="err">{{ item.text }}</div>
        </template>
        <div v-for="line in live.lines" :key="`live-${line.id}`" class="live-line" :class="line.role === 'user' ? 'msg user' : 'turn'">
          <div v-if="line.role === 'user'" class="body">{{ line.text.trim() }}</div>
          <div v-else class="msg assistant answer" :class="{ streaming: !line.done }"><Markdown :text="line.text" :streaming="!line.done" /></div>
        </div>
        <ResearchTranscript />
      </div>
    </div>
    <Transition name="fade">
      <button v-if="!pinned && (!live.blank || research.hasContent)" type="button" class="jump-latest" @click="pin">
        <Icon name="arrowDown" size="1rem" /><span>{{ chat.busy ? t('Jump to latest') : t('Back to bottom') }}</span>
      </button>
    </Transition>
  </div>
  <HistoryDialog v-if="chat.action" :action="chat.action" />
</template>
