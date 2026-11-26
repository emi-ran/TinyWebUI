/**
 * The dictation rules the composer and the chat store share. No Vue and no DOM,
 * so the tests can run them as they are.
 */
export type VoiceState = 'idle' | 'starting' | 'recording' | 'ready' | 'transcribing';

/** A recording that is being made or is ready can be sent, and only once at a time. */
export function canSubmitVoice(state: VoiceState, submitting: boolean): boolean {
  return !submitting && (state === 'recording' || state === 'ready');
}

/**
 * The mic is offered where it is available and nothing records yet. The
 * composer offers none while a question is being edited, so the composer and
 * an edit box never record together.
 */
export function canOfferMic(available: boolean, active: boolean, editing: boolean, inEditBox: boolean): boolean {
  return available && !active && (inEditBox || !editing);
}

/** The composer still holds the dictation as it was put there: nobody has edited it since. */
export function isDictatedDraft(draft: string, dictated: string | null): boolean {
  return dictated !== null && draft === dictated;
}
