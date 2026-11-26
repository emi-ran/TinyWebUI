import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPatch, changedPatch, fromConfig } from '../web/src/panels/settings/draft.ts';

const options = { admin: true, lockedKeys: new Set() };
test('storage and document settings participate in the shared draft without exposing saved keys', () => {
  const draft = fromConfig({ r2Endpoint: 'https://example.invalid', r2Bucket: 'files', r2ThresholdMb: 10, storageQuotaMb: 0,
    fileMaxMb: 100, pdfMaxPages: 1000, pdfAutoReadPages: 30, keepOriginalImages: false,
    documentModel: 'reader', documentModelBaseUrl: '', hasR2AccessKeyId: true, hasR2SecretAccessKey: true, hasDocumentModelApiKey: true });
  const base = buildPatch(draft, options);
  for (const key of ['r2AccessKeyId', 'r2SecretAccessKey', 'documentModelApiKey']) assert.equal(key in base, false);
  draft.form.pdfAutoReadPages = '8'; draft.form.storageQuotaMb = '500'; draft.form.keepOriginalImages = 'true';
  assert.deepEqual(changedPatch(buildPatch(draft, options), base, base).patch, { storageQuotaMb: 500, pdfAutoReadPages: 8, keepOriginalImages: true });
  draft.form.clearR2SecretAccessKey = 'true'; draft.form.clearDocumentModelApiKey = 'true';
  const next = buildPatch(draft, options);
  assert.equal(next.r2SecretAccessKey, null); assert.equal(next.documentModelApiKey, null);
  assert.equal('r2SecretAccessKey' in buildPatch(draft, { ...options, lockedKeys: new Set(['r2SecretAccessKey']) }), false);
  assert.equal('documentModel' in buildPatch(draft, { ...options, admin: false }), false);
});
