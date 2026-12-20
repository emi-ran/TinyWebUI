<script setup lang="ts">
/**
 * The bar under a message box: the + (attach files, switch tools), the model
 * chip (which model answers, how hard it thinks) and, in the slot, the box's
 * own buttons. Shared by the composer and a question edited in place; `lane`
 * says whose staging list a picked file joins.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { FEATURE } from '../../../../shared/features.ts';
import { useSession } from '../../stores/session.ts';
import { useConfig } from '../../stores/config.ts';
import { useChat } from '../../stores/chat.ts';
import { useAttachments, isLongPaste, DOC_ACCEPT, type Lane } from '../../stores/attachments.ts';
import { usePanels, PANEL } from '../../stores/panels.ts';
import { useResearch } from '../../stores/research.ts';
import Icon from '../../ui/Icon.vue';
import Popover from '../../ui/Popover.vue';
import ToolsMenu from './ToolsMenu.vue';
import ModelMenu from './ModelMenu.vue';
import { loadCatalog } from './model_catalog.ts';
import LibraryDialog from './LibraryDialog.vue';
import CameraDialog from './CameraDialog.vue';
import { levelName } from './levels.ts';
import { t } from '../../i18n/i18n.ts';

const props = withDefaults(defineProps<{
  lane?: Lane, centred?: boolean, live?: boolean,
  /** Not the open chat's composer (a project page): nothing about that chat shows on it. */
  detached?: boolean
}>(), { lane: 'compose', centred: false, live: false, detached: false });
const session = useSession();
const config = useConfig();
const chat = useChat();
const attachments = useAttachments();
const panels = usePanels();
const research = useResearch();

const docInput = ref<HTMLInputElement>();
const imageInput = ref<HTMLInputElement>();
const cameraInput = ref<HTMLInputElement>();
const attachBtn = ref<HTMLButtonElement>();
const modelBtn = ref<HTMLButtonElement>();
const popover = ref<InstanceType<typeof Popover>>();
const menu = ref<'tools' | 'model' | null>(null);
const library = ref(false);
const camera = ref(false);
// The composer's own elements keep their ids (themes rely on #status); a copy in a message has none.
const main = computed(() => props.lane === 'compose');

// The + opens attach and tools; with neither there is nothing in it.
const showAttach = computed(() => session.can(FEATURE.ATTACHMENTS) || session.can(FEATURE.IMAGES) || session.can(FEATURE.TOOLS));
const picker = computed(() => session.can(FEATURE.MODEL_PICKER));
// The provider's own default asks for nothing, so the chip claims nothing.
const thinkTag = computed(() => {
  const level = session.thinkingPick;
  return level && level !== 'provider' ? level : null;
});

function stageAll(list: Iterable<File> | null | undefined) {
  for (const f of list || []) {
    const problem = attachments.stage(f, props.lane);
    if (problem) chat.addError(problem);
  }
}
// Both boxes route their paste here: copied files (a screenshot) are staged
// as if picked, and a long text paste becomes a .txt attachment.
function onPaste(e: ClipboardEvent) {
  const data = e.clipboardData;
  if (!data) return;
  if (data.files.length) {
    e.preventDefault();
    stageAll(data.files);
    return;
  }
  const text = data.getData('text/plain');
  if (!isLongPaste(text)) return;
  e.preventDefault();
  stageAll([attachments.pastedFile(text, props.lane)]);
}
function onPicked(e: Event) {
  const el = e.target as HTMLInputElement;
  stageAll(el.files);
  el.value = '';
}
// A phone's own camera app beats anything a page can draw, so a touch device
// gets it through the capture input; elsewhere a webcam dialog takes the shot.
function takePhoto() {
  if (matchMedia('(pointer: coarse)').matches || !navigator.mediaDevices?.getUserMedia) cameraInput.value?.click();
  else camera.value = true;
}

// A tap here must not take focus from the message box: the keyboard would close,
// the button would move from under the finger and the tap would be lost.
function keepKeyboard(e: MouseEvent) {
  if ((document.activeElement as HTMLElement | null)?.classList.contains('composer-input')) e.preventDefault();
}
function toggleMenu(which: 'tools' | 'model') { menu.value = menu.value === which ? null : which; }
function closeMenu(refocus = false) {
  const btn = menu.value === 'tools' ? attachBtn.value : modelBtn.value;
  menu.value = null;
  if (refocus) btn?.focus();
}
function onDocPointer(e: PointerEvent) {
  if (!menu.value) return;
  const t = e.target as Node;
  const btn = menu.value === 'tools' ? attachBtn.value : modelBtn.value;
  if (!popover.value?.el?.contains(t) && !btn?.contains(t)) closeMenu();
}
function onDocKey(e: KeyboardEvent) {
  // Escape closes the open menu first; only then does it reach the box (or the page).
  if (e.key === 'Escape' && menu.value) { e.preventDefault(); e.stopPropagation(); closeMenu(true); }
}

onMounted(() => {
  // The model menu opens with its list ready; only where the model can be picked.
  if (picker.value) loadCatalog();
  document.addEventListener('pointerdown', onDocPointer);
  document.addEventListener('keydown', onDocKey, true);
});
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointer);
  document.removeEventListener('keydown', onDocKey, true);
});

defineExpose({ stageAll, onPaste });
</script>

<template>
  <input ref="docInput" type="file" multiple hidden :accept="DOC_ACCEPT" @change="onPicked">
  <input ref="imageInput" type="file" multiple hidden accept="image/*" @change="onPicked">
  <input ref="cameraInput" type="file" hidden accept="image/*" capture="environment" @change="onPicked">
  <div class="composer-bar">
    <button v-if="showAttach && !live" :id="main ? 'attach' : undefined" ref="attachBtn" type="button" class="icon-btn composer-attach" :title="t('Attach files and tools')"
            :aria-label="t('Attach files and tools')" aria-haspopup="menu" :aria-expanded="menu === 'tools'" @mousedown="keepKeyboard" @click="toggleMenu('tools')">
      <Icon name="plus" />
    </button>
    <div v-if="main && !detached && !live && research.followUpRunId && !research.editingRunId" class="res-chip is-followup" role="group" :aria-label="t('Research follow-up')">
      <span class="res-chip-label"><Icon name="research" size=".95rem" /><span>{{ t('Research follow-up') }}</span></span>
      <button type="button" class="res-chip-remove" :aria-label="t('Return to normal chat')" :title="t('Return to normal chat')" @click="research.cancelFollowUp()">
        <Icon name="x" size=".85rem" />
      </button>
    </div>
    <span class="grow" />
    <slot />
  </div>
  <!-- The main box's model picker lives in the chat's header; an edit box keeps it in its own bar. -->
  <Teleport defer to="#model-slot" :disabled="!main">
      <!-- The chip still says which model answers when it cannot switch; it just stops being a menu. -->
      <button v-if="!live" :id="main ? 'modelBtn' : undefined" ref="modelBtn" type="button" class="model-chip composer-model" :class="{ static: !picker }" :disabled="!picker"
              aria-haspopup="menu" :aria-expanded="menu === 'model'" :title="t('Switch model')" @click="toggleMenu('model')">
        <span :id="main ? 'status' : undefined" class="composer-status" :role="main ? 'status' : undefined" :aria-live="main ? 'polite' : undefined">{{ config.status }}</span>
        <span v-if="thinkTag" class="think-tag" :class="{ off: thinkTag === 'off' }" :title="t('Thinking: {level}', { level: levelName(thinkTag) })">
          {{ levelName(thinkTag) }}
        </span>
        <Icon class="chev" name="chevronDown" />
      </button>
    <Popover v-if="menu === 'model'" ref="popover" side="right">
      <ModelMenu @close="closeMenu()" />
    </Popover>
  </Teleport>
  <Popover v-if="menu === 'tools'" ref="popover" side="left" :centred="centred">
    <ToolsMenu @pick-docs="closeMenu(); docInput?.click()" @pick-images="closeMenu(); imageInput?.click()"
               @take-photo="closeMenu(); takePhoto()" @library="closeMenu(); library = true"
               @manage="closeMenu(); panels.openPanel(PANEL.MCP)" @close="closeMenu()" />
  </Popover>
  <LibraryDialog v-if="library" :lane="lane" @close="library = false" />
  <CameraDialog v-if="camera" @close="camera = false" @photo="stageAll([$event])" />
</template>
