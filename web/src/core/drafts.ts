/**
 * What was typed but not sent, per chat, kept in this browser so that opening
 * another chat or a reload does not lose it or carry it into the wrong one.
 * The key '' is the chat not started yet. Kept per person: two people signing
 * in on one browser never see each other's.
 */
const MAX_CHATS = 50;
const MAX_CHARS = 100_000;

const keyOf = (user: string) => `tinywebui.drafts.${user}`;

function read(user: string): Record<string, string> {
  try {
    const found = JSON.parse(localStorage.getItem(keyOf(user)) || '{}');
    return found && typeof found === 'object' && !Array.isArray(found) ? found : {};
  } catch { return {}; }
}

export function loadDraft(user: string, chat: string): string {
  const text = read(user)[`c:${chat}`];
  return typeof text === 'string' ? text : '';
}

/** Saves a chat's draft; an empty one is removed. The chats typed in longest ago go first past the limit. */
export function saveDraft(user: string, chat: string, text: string): void {
  const all = read(user);
  const key = `c:${chat}`;
  if (!text && !(key in all)) return;
  delete all[key];
  if (text) all[key] = text.slice(0, MAX_CHARS);
  const keys = Object.keys(all);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_CHATS))) delete all[old];
  try {
    if (Object.keys(all).length) localStorage.setItem(keyOf(user), JSON.stringify(all));
    else localStorage.removeItem(keyOf(user));
  } catch { /* storage blocked or full: the draft lives as long as the page does */ }
}

export function clearDrafts(user: string): void {
  try { localStorage.removeItem(keyOf(user)); } catch { /* storage blocked */ }
}
