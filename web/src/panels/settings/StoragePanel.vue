<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { t } from '../../i18n/i18n.ts';
import { sizeText } from '../../core/size.ts';
import type { StorageUsageReply, TestReply } from '../../../../shared/api.ts';
import { useChat } from '../../stores/chat.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import { useSettingsDraft } from './draft_store.ts';
import SettingsHead from './SettingsHead.vue';
import SaveBar from './SaveBar.vue';
const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked } = store;
const result = ref('');
const usage = ref<StorageUsageReply>();
async function open() { await store.open(); try { usage.value = await api.get<StorageUsageReply>('/api/storage/usage'); } catch (err) { result.value = (err as Error).message; } }
async function test() { result.value = t('Testing saved settings…'); try { const r = await api.post<TestReply>('/api/storage/test'); result.value = r.message; } catch (err) { result.value = (err as Error).message; } }
const { isOpen } = usePanel(PANEL.STORAGE, { onOpen: open, onClose: ({ swapping }) => { if (!swapping) useChat().focusTick++; }, canClose: store.canClose });
</script>
<template>
<section :id="PANEL.STORAGE" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Storage')">
<SettingsHead :title="t('Storage')" />
<div v-if="draft" class="settings-content"><section class="set-group"><header><h3>{{ t('R2 storage') }}</h3><p>{{ t('Configure where larger files are stored.') }}</p></header><div class="set-grid"><div><label for="r2Endpoint">{{ t('R2 endpoint') }}</label><input id="r2Endpoint" v-model="draft.form.r2Endpoint" type="url" :disabled="locked('r2Endpoint')"><small>{{ t('Cloudflare R2 endpoint.') }}</small></div><div><label for="r2Bucket">{{ t('Bucket') }}</label><input id="r2Bucket" v-model="draft.form.r2Bucket" type="text" :disabled="locked('r2Bucket')"><small>{{ t('Bucket used for large files.') }}</small></div><div><label for="r2AccessKeyId">{{ t('Access key ID') }}</label><input id="r2AccessKeyId" v-model="draft.form.r2AccessKeyId" type="password" autocomplete="new-password" :disabled="locked('r2AccessKeyId') || draft.form.clearR2AccessKeyId === 'true'" :placeholder="store.cfg?.hasR2AccessKeyId ? t('Set; blank keeps it') : t('Optional')"><small>{{ t('Write-only; blank keeps the saved value.') }}</small></div>
<div v-if="store.cfg?.hasR2AccessKeyId"><label for="clearR2AccessKeyId">{{ t('Remove access key ID') }}</label><input id="clearR2AccessKeyId" v-model="draft.form.clearR2AccessKeyId" type="checkbox" true-value="true" false-value="false" :disabled="locked('r2AccessKeyId')"><small>{{ t('Remove it when changes are saved.') }}</small></div><div><label for="r2SecretAccessKey">{{ t('Secret access key') }}</label><input id="r2SecretAccessKey" v-model="draft.form.r2SecretAccessKey" type="password" autocomplete="new-password" :disabled="locked('r2SecretAccessKey') || draft.form.clearR2SecretAccessKey === 'true'" :placeholder="store.cfg?.hasR2SecretAccessKey ? t('Set; blank keeps it') : t('Optional')"><small>{{ t('Write-only; blank keeps the saved value.') }}</small></div>
<div v-if="store.cfg?.hasR2SecretAccessKey"><label for="clearR2SecretAccessKey">{{ t('Remove secret access key') }}</label><input id="clearR2SecretAccessKey" v-model="draft.form.clearR2SecretAccessKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('r2SecretAccessKey')"><small>{{ t('Remove it when changes are saved.') }}</small></div><div><label for="r2ThresholdMb">{{ t('R2 threshold (MB)') }}</label><input id="r2ThresholdMb" v-model="draft.form.r2ThresholdMb" type="number" :disabled="locked('r2ThresholdMb')"><small>{{ t('Files above this size use R2 when configured.') }}</small></div><div><label for="storageQuotaMb">{{ t('Storage quota (MB)') }}</label><input id="storageQuotaMb" v-model="draft.form.storageQuotaMb" type="number" :disabled="locked('storageQuotaMb')"><small>{{ t('0 means unlimited.') }}</small></div></div><div class="connection-test"><button type="button" @click="test">{{ t('Test connection') }}</button><p v-if="result" role="status">{{ result }}</p><small>{{ t('Tests the saved settings.') }}</small></div></section><section v-if="usage" class="set-group"><header><h3>{{ t('Storage usage') }}</h3><p>{{ usage.quotaBytes ? t('{used} used of {quota}.', { used: sizeText(usage.totalBytes), quota: sizeText(usage.quotaBytes) }) : t('{used} used.', { used: sizeText(usage.totalBytes) }) }}</p></header>
<div v-for="item in usage.byKind" :key="item.kind" class="storage-kind"><span>{{ item.kind }}</span><div class="storage-bar"><span :style="{ width: ((item.localBytes / (usage.totalBytes || 1)) * 100) + '%' }" /><span :style="{ width: ((item.r2Bytes / (usage.totalBytes || 1)) * 100) + '%' }" /></div></div>
<p class="storage-legend"><span>{{ t('Local') }}</span><span>R2</span><small>{{ t('File counts appear in parentheses.') }}</small></p><table class="data-table"><thead><tr><th>{{ t('Kind') }}</th><th class="num">{{ t('Local') }}</th><th class="num">R2</th></tr></thead><tbody><tr v-for="item in usage.byKind" :key="item.kind"><td>{{ item.kind }}</td><td class="num">{{ sizeText(item.localBytes) }} ({{ item.localCount }})</td><td class="num">{{ sizeText(item.r2Bytes) }} ({{ item.r2Count }})</td></tr></tbody></table></section>

</div><SaveBar /></section>
</template>

<style scoped>.storage-bar { display: flex; height: .45rem; background: var(--line); } .storage-bar span:first-child { background: var(--chart-1); } .storage-bar span:last-child { background: var(--chart-2); } .storage-kind { margin: .5rem 0; } .storage-legend { display: flex; gap: 1rem; flex-wrap: wrap; } .storage-legend span::before { content: ""; display: inline-block; width: .7rem; height: .7rem; margin-right: .3rem; background: var(--chart-1); } .storage-legend span:nth-child(2)::before { background: var(--chart-2); }</style>
