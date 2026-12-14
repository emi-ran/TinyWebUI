<script setup lang="ts">
/**
 * One MCP server's tools, inside its card: the switch that connects or
 * disconnects it, why it failed and when it tries again, its instructions,
 * and each tool with its own switch and approval.
 */
import { useConfig } from '../../stores/config.ts';
import { locale, t } from '../../i18n/i18n.ts';
import { useToolActions } from './tool_actions.ts';
import ToolRow from './ToolRow.vue';
import LongError from './LongError.vue';
import type { ToolsReply } from '../../../../shared/api.ts';

defineProps<{ server: ToolsReply['servers'][number] }>();

const config = useConfig();
const { toggleTool, setApproval, retry, toggleServer, defaultApproval } = useToolActions();
const STATUS_LABEL: Record<string, string> = { ok: t('Connected'), disabled: t('Off'), error: t('Failed to connect'), retired: t('Retired') };
const installHref = (url: string) => (/^https:\/\//.test(url) ? url : '#');
const checked = (e: Event) => (e.target as HTMLInputElement).checked;
</script>

<template>
  <div class="tool-group server" :class="server.status">
    <div class="tool-group-h">
      <!-- The box is the switch (in use or not); the dot and its words say how that went. -->
      <label class="tgl" :title="server.status === 'retired' ? t('Retired server') : server.status === 'disabled' ? t('Off: tick to connect again') : t('On: untick to disconnect this server')">
        <input type="checkbox" :checked="server.status !== 'disabled' && server.status !== 'retired'" :disabled="config.readOnly || server.status === 'retired'"
               :aria-label="t('Use {name}', { name: server.name })" @change="toggleServer(server.name, !checked($event))">
      </label>
      <span class="dot" /><span class="name">{{ STATUS_LABEL[server.status] || server.status }}</span>
      <span class="meta">{{ server.status === 'ok' ? (server.tools.length === 1 ? t('1 tool') : t('{n} tools', { n: server.tools.length })) : server.install ? t('needs {name}', { name: server.install.name }) : '' }}</span>
    </div>
    <div v-if="(server.status === 'error' || server.status === 'retired') && server.error" :class="server.status === 'retired' ? 'usage' : 'tool-group-err'">
      <LongError :text="server.error" mono />
      <a v-if="server.install" class="install-link" :href="installHref(server.install.url)" target="_blank" rel="noopener noreferrer">{{ t('Install {name}', { name: server.install.name }) }}</a>
    </div>
    <div v-if="server.status === 'error'" class="tool-group-retry">
      <span v-if="server.retry">{{ server.retry.nextAt ? (server.retry.attempts === 1 ? t('1 failed attempt · tries again at {time}', { time: new Date(server.retry.nextAt).toLocaleTimeString(locale) }) : t('{n} failed attempts · tries again at {time}', { n: server.retry.attempts, time: new Date(server.retry.nextAt).toLocaleTimeString(locale) })) : (server.retry.attempts === 1 ? t('1 failed attempt') : t('{n} failed attempts', { n: server.retry.attempts })) }}</span>
      <button type="button" @click="retry(server.name)">{{ t('Retry now') }}</button>
    </div>
    <details v-if="server.status === 'ok' && server.instructions" class="tool-group-instructions">
      <summary>{{ t('Instructions') }}</summary>
      <div class="body">{{ server.instructions }}</div>
    </details>
    <template v-if="server.status === 'ok'">
      <div v-if="!server.tools.length" class="empty">{{ t('No tools') }}</div>
      <ToolRow v-for="t in server.tools" :key="t.name" :tool="t" :read-only="config.readOnly" :default-approval="defaultApproval(t)"
               @toggle="toggleTool(t.name, $event)" @approval="setApproval(t.name, $event)" />
    </template>
  </div>
</template>
