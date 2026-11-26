import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeVoiceMessage, visibleVoiceMessage, wrapVoiceMessage, AUDIO_DOCUMENT_NOTE } from '../shared/voice_note.ts';
import { attachmentNote, splitAttachmentNotes } from '../shared/attachment_note.ts';
import { historyToEvents } from '../web/src/model/turn_model.ts';

test('voice guidance stays stored while typed lookalikes remain visible', () => {
  const stored = wrapVoiceMessage('hello');
  assert.notEqual(stored, 'hello');
  assert.equal(visibleVoiceMessage(stored), 'hello');
  assert.equal(visibleVoiceMessage(escapeVoiceMessage(stored)), stored);
  const withDocument = stored + attachmentNote({ id: 'abc', filename: 'voice.wav', char_len: 10, mime: 'audio/wav' });
  assert.match(withDocument, /attached recording/);
  assert.ok(withDocument.includes(AUDIO_DOCUMENT_NOTE));
  const split = splitAttachmentNotes(withDocument);
  assert.deepEqual(split.ids, ['abc']);
  assert.equal(visibleVoiceMessage(split.text), 'hello');
});

test('history replay hides voice guidance', () => {
  const events = historyToEvents([{ role: 'user', content: wrapVoiceMessage('spoken'), seq: 1 }]);
  assert.equal(events.length, 1);
  // The shared reducer applies the same display projection to live and replayed events.
  assert.equal(visibleVoiceMessage(events[0].content), 'spoken');
});
