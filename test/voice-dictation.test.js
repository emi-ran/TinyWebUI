import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canOfferMic, canSubmitVoice, isDictatedDraft } from '../web/src/model/dictation.ts';

test('the mic is offered in the composer only while no question is being edited', () => {
  assert.equal(canOfferMic(true, false, false, false), true);
  // The composer's mic is hidden while an edit box is open.
  assert.equal(canOfferMic(true, false, true, false), false);
  // The edit box always offers it (the question being edited is its own).
  assert.equal(canOfferMic(true, false, true, true), true);
  // Never while something records, nor where the feature is unavailable.
  assert.equal(canOfferMic(true, true, false, false), false);
  assert.equal(canOfferMic(true, true, true, true), false);
  assert.equal(canOfferMic(false, false, false, true), false);
});

test('a recording is sent once: starting, transcribing and idle states refuse a second send', () => {
  assert.equal(canSubmitVoice('recording', false), true);
  assert.equal(canSubmitVoice('ready', false), true);
  // A second click while the first send is still in flight.
  assert.equal(canSubmitVoice('recording', true), false);
  assert.equal(canSubmitVoice('ready', true), false);
  assert.equal(canSubmitVoice('transcribing', false), false);
  assert.equal(canSubmitVoice('starting', false), false);
  assert.equal(canSubmitVoice('idle', false), false);
});

test('a dictated draft keeps its note only while it is unchanged', () => {
  const dictated = 'Call the office at nine';
  assert.equal(isDictatedDraft(dictated, dictated), true);
  // A hand edit, even one character, drops the dictated note.
  assert.equal(isDictatedDraft(dictated + '.', dictated), false);
  assert.equal(isDictatedDraft(dictated, null), false);
  // Text typed after a chat switch or a sent message is not dictated.
  assert.equal(isDictatedDraft('', null), false);
});
