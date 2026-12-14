<script setup lang="ts">
import { computed, ref } from 'vue';
import { api } from '../../core/api.ts';
import { t } from '../../i18n/i18n.ts';
import type { TestReply } from '../../../../shared/api.ts';
import { useChat } from '../../stores/chat.ts';
import { PANEL } from '../../stores/panels.ts';
import { usePanel } from '../usePanel.ts';
import { useSettingsDraft } from './draft_store.ts';
import SettingsHead from './SettingsHead.vue';
import SaveBar from './SaveBar.vue';
import Switch from '../../ui/Switch.vue';
const store = useSettingsDraft();
const draft = computed(() => store.draft);
const { locked } = store;
const result = ref('');
async function open() { await store.open(); }
async function test() { result.value = t('Testing saved settings…'); try { const r = await api.post<TestReply>('/api/files/test-model'); result.value = r.message; } catch (err) { result.value = (err as Error).message; } }
const { isOpen } = usePanel(PANEL.DOCUMENTS, { onOpen: open, onClose: ({ swapping }) => { if (!swapping) useChat().focusTick++; }, canClose: store.canClose });
</script>
<template>
<section :id="PANEL.DOCUMENTS" class="set-panel" :class="{ open: isOpen }" :aria-label="t('Documents')">
<SettingsHead :title="t('Documents')" />
<div v-if="draft" class="settings-content"><section class="set-group"><header><h3>{{ t('Reading') }}</h3><p>{{ t('Configure the model used to read pages.') }}</p></header><div class="set-grid"><div><label for="documentModel">{{ t('Reading model') }}</label><input id="documentModel" v-model="draft.form.documentModel" type="text" :disabled="locked('documentModel')"><small>{{ t('Model ID for reading document pages.') }}</small></div><div><label for="documentModelBaseUrl">{{ t('Base URL') }}</label><input id="documentModelBaseUrl" v-model="draft.form.documentModelBaseUrl" type="url" :disabled="locked('documentModelBaseUrl')"><small>{{ t('Optional separate OpenAI-compatible endpoint.') }}</small></div><div><label for="documentModelApiKey">{{ t('API key') }}</label><input id="documentModelApiKey" v-model="draft.form.documentModelApiKey" type="password" autocomplete="new-password" :disabled="locked('documentModelApiKey') || draft.form.clearDocumentModelApiKey === 'true'" :placeholder="store.cfg?.hasDocumentModelApiKey ? t('Set; blank keeps it') : t('Optional')"><small>{{ t('Write-only; blank keeps the saved value.') }}</small></div>
<div v-if="store.cfg?.hasDocumentModelApiKey"><label for="clearDocumentModelApiKey">{{ t('Remove API key') }}</label><input id="clearDocumentModelApiKey" v-model="draft.form.clearDocumentModelApiKey" type="checkbox" true-value="true" false-value="false" :disabled="locked('documentModelApiKey')"><small>{{ t('Remove it when changes are saved.') }}</small></div><div><label for="pdfAutoReadPages">{{ t('Auto-read page limit') }}</label><input id="pdfAutoReadPages" v-model="draft.form.pdfAutoReadPages" type="number" :disabled="locked('pdfAutoReadPages')"><small>{{ t('Pages read automatically before asking.') }}</small></div><div><label for="fileMaxMb">{{ t('Maximum file size (MB)') }}</label><input id="fileMaxMb" v-model="draft.form.fileMaxMb" type="number" :disabled="locked('fileMaxMb')"><small>{{ t('Largest permitted upload.') }}</small></div><div><label for="pdfMaxPages">{{ t('Maximum pages') }}</label><input id="pdfMaxPages" v-model="draft.form.pdfMaxPages" type="number" :disabled="locked('pdfMaxPages')"><small>{{ t('Largest permitted document page count.') }}</small></div><div><label for="keepOriginalImages">{{ t('Keep original images') }}</label><Switch id="keepOriginalImages" :on="draft.form.keepOriginalImages === 'true'" :label="t('Keep original images')" :read-only="locked('keepOriginalImages')" :toggle="async (next: boolean) => { draft!.form.keepOriginalImages = String(next); }" /><small>{{ t('Keep the original alongside a resized image.') }}</small></div></div><div class="connection-test"><button type="button" @click="test">{{ t('Test connection') }}</button><p v-if="result" role="status">{{ result }}</p><small>{{ t('Tests the saved settings.') }}</small></div></section>

</div><SaveBar /></section>
</template>
