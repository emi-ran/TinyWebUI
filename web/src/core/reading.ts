/** The text selected inside `within` (or anywhere on the page), if any. */
export function hasSelection(within?: Node | null): boolean {
  const sel = document.getSelection?.();
  if (!sel || sel.isCollapsed || !sel.anchorNode) return false;
  return !within || within.contains(sel.anchorNode) || within.contains(sel.focusNode);
}

/** The person is selecting text or using another field: moving the focus now would undo that. */
export function occupied(): boolean {
  if (hasSelection()) return true;
  const el = document.activeElement;
  return Boolean(el?.matches?.('input, textarea, select, [contenteditable]') || el?.closest?.('dialog[open]'));
}
