import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingPages, needsPageImage, fitImage, downloadBytes, DOWNLOAD_ATTEMPTS, DOWNLOAD_FAILED } from '../web/src/core/file_processing_logic.ts';
import { animatedImage, imageName } from '../web/src/core/image_processing.ts';

test('resume plans missing pages including a scanned page without its image', () => {
  assert.deepEqual(missingPages(4, [
    { page: 1, status: 'text', hasText: true, hasImage: false },
    { page: 2, status: 'needs_read', hasText: false, hasImage: false },
    { page: 4, status: 'needs_read', hasText: false, hasImage: true }
  ]), [2, 3]);
});
test('scanned pages and bounded image size', () => {
  assert.equal(needsPageImage('  \ufffd \n'), true);
  assert.equal(needsPageImage('İstanbul 中文 42'), false);
  assert.deepEqual(fitImage(4000, 2000), { width: 2048, height: 1024 });
  assert.deepEqual(fitImage(200, 100), { width: 200, height: 100 });
});
test('a download answered without a complete 200 is asked for again, then fails with the reason', async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => { waits.push(ms); };
  const answers = [() => new Response(null, { status: 204 }), () => new Response('', { status: 200 }), () => new Response('%PDF', { status: 200 })];
  const blob = await downloadBytes(() => answers.shift()!(), wait);
  assert.equal(await blob.text(), '%PDF');
  assert.equal(waits.length, 2);
  const truncated = [() => new Response('abc', { status: 200, headers: { 'content-length': '5' } }), () => new Response(null, { status: 204 }), () => new Response('', { status: 200 })];
  let calls = 0;
  await assert.rejects(downloadBytes(() => { calls++; return Promise.resolve(truncated.shift()!()); }, wait),
    (error: Error) => error.message === DOWNLOAD_FAILED && /download manager or browser extension/.test(error.message));
  assert.equal(calls, DOWNLOAD_ATTEMPTS);
  const compressed = new Response('%PDF', { status: 200, headers: { 'content-encoding': 'gzip', 'content-length': '2' } });
  assert.equal(await (await downloadBytes(() => Promise.resolve(compressed), wait)).text(), '%PDF');
});
test('image naming and WebP animation detection', () => {
  assert.equal(imageName('photo.jpg', 'image/webp'), 'photo.webp');
  assert.equal(imageName('art.svg', 'image/svg+xml'), 'art.svg');
  const webp = Uint8Array.from([82,73,70,70, 14,0,0,0, 87,69,66,80, 86,80,56,88, 1,0,0,0, 2,0]);
  assert.equal(animatedImage(webp, 'image/webp'), true);
  webp[20] = 0; assert.equal(animatedImage(webp, 'image/webp'), false);
});
