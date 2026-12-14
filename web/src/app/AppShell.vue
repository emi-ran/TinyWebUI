<script setup lang="ts">
/**
 * The signed-in app: the sidebar, the chat, the Files and MCP pages over it, the
 * settings dialog, and the file viewer over everything. The only wiring: stores do nothing until this starts them.
 */
import { nextTick, onBeforeUnmount, onMounted, watch, watchEffect } from 'vue';
import { t } from '../i18n/i18n.ts';
import { FEATURE } from '../../../shared/features.ts';
import { useSession } from '../stores/session.ts';
import { useConfig } from '../stores/config.ts';
import { useChats } from '../stores/chats.ts';
import { useChat } from '../stores/chat.ts';
import { usePanels, PANEL } from '../stores/panels.ts';
import { useUi } from '../stores/ui.ts';
import { useFeedback } from '../stores/feedback.ts';
import { useTheme } from '../stores/theme.ts';
import Icon from '../ui/Icon.vue';
import Sidebar from '../chat/sidebar/Sidebar.vue';
import ChatView from '../chat/ChatView.vue';
import SettingsDialog from './SettingsDialog.vue';
import NotificationPrompt from './NotificationPrompt.vue';
import { FileViewer, LAZY, ResearchPanel, warmUp } from './lazy.ts';
import { useViewer } from '../stores/viewer.ts';
import { useLive } from '../stores/live.ts';
import { useReadAloud } from '../stores/read_aloud.ts';
import { useResearch } from '../stores/research.ts';
import { onNotificationChat, syncPush } from '../core/push.ts';

const session = useSession();
const config = useConfig();
const chat = useChat();
const live = useLive();
const readAloud = useReadAloud();
const research = useResearch();
const panels = usePanels();
const ui = useUi();
const feedback = useFeedback();
const viewer = useViewer();
watch(() => chat.chatId, () => { if (viewer.docked) viewer.close(); readAloud.stop(); });
watch(() => config.cfg, () => { if (session.can(FEATURE.READ_ALOUD)) readAloud.init(); });
let roomObserver: ResizeObserver | undefined;
let stopNotifications: (() => void) | undefined;

// What themes may read (web/public/themes/README.md): the app's state as
// attributes on <html>, never its internals.
watchEffect(() => {
  const root = document.documentElement.dataset;
  root.busy = chat.busy ? 'true' : 'false';
  root.empty = chat.empty ? 'true' : 'false';
  root.live = live.active ? 'true' : 'false';
});

function onMenu() {
  ui.toggleMenu();
  // This button hides as the sidebar opens; focus goes on to the toggle that took its place.
  if (!ui.narrow) nextTick(() => document.getElementById('side-collapse')?.focus());
}

function onKey(e: KeyboardEvent) {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  // A dialog over the page takes Escape for itself; the source pane stays.
  if (viewer.docked && !document.querySelector('dialog[open]')) { viewer.close(); return; }
  if (research.docked && research.activeRun && !document.querySelector('dialog[open]')) { research.closePanel(); return; }
  if (ui.narrow && ui.drawerOpen) { ui.closeDrawer(); return; }
  panels.escape();
}

onMounted(() => {
  ui.init();
  chat.init();
  live.init();
  research.init();
  chat.start();
  useChats().load();
  stopNotifications = onNotificationChat((id) => { if (panels.closeAll()) chat.openChat(id); });
  void syncPush().catch(() => { /* tried again on the next start */ });
  // The theme the server says, over the one App painted from last visit.
  useTheme().load();
  // Tools render read-only for non-admins, so they wait on the config.
  config.load().then(() => {
    if (config.setupNeeded) panels.openPanel(PANEL.MODELS);
    if (session.can(FEATURE.TOOLS)) config.loadTools();
  });
  if (session.can(FEATURE.MCP)) config.loadMcp();
  document.addEventListener('keydown', onKey);
  const main = document.querySelector('main');
  if (main) {
    roomObserver = new ResizeObserver(() => {
      const pane = document.querySelector('.source-pane');
      const total = main.getBoundingClientRect().width + (pane?.getBoundingClientRect().width ?? 0);
      if (viewer.docked && pane && total < 864) viewer.docked = false;
      if (research.activeRun) research.docked = !ui.narrow && total >= 864;
    });
    roomObserver.observe(main);
  }
  // The pages behind the chat are fetched once the browser is idle, so their first open is instant.
  warmUp([...panels.sections.map((s) => s.panel), PANEL.FILES, PANEL.MCP]);
});
onBeforeUnmount(() => { stopNotifications?.(); readAloud.stop();document.removeEventListener('keydown', onKey); roomObserver?.disconnect(); });
</script>

<template>
  <div id="shell" :class="{ 'side-collapsed': ui.collapsed && !ui.narrow, 'has-source': (viewer.docked && viewer.current) || (!ui.narrow && research.docked && research.activeRun) }">
    <div id="side-backdrop" :class="{ open: ui.narrow && ui.drawerOpen }" @click="ui.closeDrawer()" />
    <Sidebar />
    <main :class="{ 'empty-chat': live.blank && !research.hasContent && !research.error }" :inert="ui.narrow && ui.drawerOpen">
      <!-- The way back to the sidebar, and so out of every panel: on a phone it
           opens the drawer; on a desktop it shows only while the sidebar is
           collapsed, since the open sidebar carries its own toggle. -->
      <button v-show="ui.narrow || ui.collapsed" id="menu" class="icon-btn" type="button" :aria-label="t('Show sidebar')" :title="t('Show sidebar')" aria-controls="side"
              :aria-expanded="ui.narrow ? ui.drawerOpen : !ui.collapsed" @click="onMenu">
        <Icon name="sidebar" />
        <span v-if="feedback.unread" class="red-dot" role="img" :aria-label="t('{count} unread', { count: feedback.unread })" />
      </button>
      <component :is="LAZY[PANEL.PROJECT]" v-if="panels.seen.has(PANEL.PROJECT)" />
      <component :is="LAZY[PANEL.FILES]" v-if="panels.seen.has(PANEL.FILES)" />
      <component :is="LAZY[PANEL.MCP]" v-if="panels.seen.has(PANEL.MCP)" />
      <ChatView />
    </main>
    <Transition name="source-pane"><FileViewer v-if="viewer.current" /></Transition>
    <Transition name="source-pane"><ResearchPanel v-if="research.activeRun" /></Transition>
    <SettingsDialog />
    <NotificationPrompt />
  </div>
</template>
