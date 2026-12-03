import test from 'node:test';
import assert from 'node:assert/strict';
import { speakableText, speechChunks } from '../server/tts_text.ts';

test('speech removes code, citations and URLs while keeping prose', () => {
  const text = '# Merhaba **dünya**\n```js\nsecret()\n```\n[Kaynak](cite:file/abc#page=1) [bağlantı](https://example.com) https://example.com [1] `kod`';
  assert.equal(speakableText(text), 'Merhaba dünya bağlantı');
  assert.equal(speakableText('```\nkod\n``` https://example.com'), '');
});

test('speech chunks preserve words and bound long sentences and words', () => {
  const chunks = speechChunks('Bir cümle. İkinci uzun cümle! abcdefghijklmnop', 10);
  assert.ok(chunks.every(chunk => chunk.length <= 10));
  assert.equal(chunks.join(' ').replace(/\s/g, ''), 'Bircümle.İkinciuzuncümle!abcdefghijklmnop');
  assert.deepEqual(speechChunks(''), []);
});
