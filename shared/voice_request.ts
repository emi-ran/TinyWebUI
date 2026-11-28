const MARK = '\u2063tinywebui-voice-request-v1\u2063';

export const wrapVoiceRequest = (text: string): string => MARK + text;
export const isVoiceRequest = (text: string): boolean => text.startsWith(MARK);
export const visibleVoiceRequest = (text: string): string => isVoiceRequest(text) ? text.slice(MARK.length) : text;
