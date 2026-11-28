import test from 'node:test';
import assert from 'node:assert/strict';
import { delegationContextMessages, liveTextChunks, sessionContextMessages } from '../web/src/core/live_messages.ts';

test('live context chunks preserve Unicode and stay within 500 UTF-8 bytes', () => {
  const text = 'a'.repeat(499) + '😀' + 'ş'.repeat(400) + '終';
  const chunks = liveTextChunks(text);
  assert.equal(chunks.join(''), text);
  assert.ok(chunks.every((chunk) => Buffer.byteLength(chunk, 'utf8') <= 500));
  assert.deepEqual(liveTextChunks(''), []);
  assert.deepEqual(sessionContextMessages(text).map((message) => message.content[0].text), chunks);
});

test('delegation response names the item and asks the model to answer', () => {
  const messages = delegationContextMessages('item-1');
  assert.ok(messages.length > 0);
  for (const message of messages) {
    assert.equal(message.type, 'delegation.context.append');
    assert.equal(message.delegation_item_id, 'item-1');
    assert.equal(message.content[0].type, 'input_text');
    assert.ok(Buffer.byteLength(message.content[0].text, 'utf8') <= 500);
  }
  assert.match(messages.map((message) => message.content[0].text).join(''), /tools are unavailable.*answer/i);
});

test('delegation results are capped and chunked without splitting Unicode', () => {
  const text = '😀'.repeat(4500);
  const messages = delegationContextMessages('item-2', text);
  assert.equal(messages.map((message) => message.content[0].text).join(''), '😀'.repeat(4000));
  assert.ok(messages.every((message) => Buffer.byteLength(message.content[0].text, 'utf8') <= 500));
});
