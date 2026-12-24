/**
 * The transcript's one scroll owner. It follows new output while the reader
 * is at the bottom and leaves them where they are once they scroll up; layout
 * that changes on its own (images decoding, the activity folding, the
 * composer growing) is caught by watching sizes, not by every writer
 * remembering to scroll.
 *
 * Reading must never be fought: the moment the reader scrolls up (wheel,
 * touch, keys, dragging the scrollbar) following stops, however little they
 * moved. Following resumes only at the very end or via Jump to latest. A
 * scroll the page makes by itself (content shrinking and clamping the
 * position) is not the reader's and never unpins. Selecting text is reading
 * too: following stops rather than slide the text out from under the pointer.
 */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';
import { hasSelection } from '../../core/reading.ts';

// Within this many pixels of the end counts as "at the end" (sub-pixel rounding only).
const SLACK = 2;
// A scroll event this soon after wheel/touch/key/drag input is the reader's own.
const INTENT_MS = 250;
// How long a reload of the same chat may take to refill what the reader was looking at.
const HOLD_MS = 5000;

export function useStickToBottom(scroller: Ref<HTMLElement | undefined>, content: Ref<HTMLElement | undefined>) {
  const pinned = ref(true);
  let observer: ResizeObserver | undefined;
  let lastIntent = 0;
  let dragging = false;
  let touchY = 0;
  // Where the reader was when the same chat was reloaded under them.
  let held: { top: number, until: number } | null = null;

  const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < SLACK;
  const intent = () => { lastIntent = performance.now(); held = null; };
  const wanted = () => dragging || performance.now() - lastIntent < INTENT_MS;

  function toBottom() {
    const el = scroller.value;
    if (!el) return;
    const end = el.scrollHeight - el.clientHeight;
    if (el.scrollTop < end) el.scrollTop = end;
  }
  /** Puts a held reader back as far as the content reaches so far. False when nobody is held. */
  function keepPlace(): boolean {
    if (held && performance.now() > held.until) held = null;
    if (!held || !scroller.value) return false;
    scroller.value.scrollTop = held.top;
    return true;
  }
  function onSize() {
    if (keepPlace() || !pinned.value) return;
    if (hasSelection(content.value)) pinned.value = false;
    else toBottom();
  }
  function onScroll() {
    const el = scroller.value;
    // While held, the end is only the end of what has been refilled so far.
    if (!el || (held && performance.now() <= held.until)) return;
    if (atBottom(el)) pinned.value = true;
    else if (wanted()) pinned.value = false;
  }
  function onWheel(e: WheelEvent) {
    intent();
    if (e.deltaY < 0 && (scroller.value?.scrollTop ?? 0) > 0) pinned.value = false;
  }
  function onTouchStart(e: TouchEvent) { touchY = e.touches[0]?.clientY ?? 0; }
  function onTouchMove(e: TouchEvent) {
    const y = e.touches[0]?.clientY ?? 0;
    intent();
    // Finger moving down drags the content down: the reader is going up.
    if (y > touchY + 2 && (scroller.value?.scrollTop ?? 0) > 0) pinned.value = false;
    touchY = y;
  }
  function onPointerDown(e: PointerEvent) { if (e.target === scroller.value) { dragging = true; intent(); } }
  function onPointerUp() { dragging = false; }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'ArrowUp' || e.key === 'PageUp' || e.key === 'Home' || e.key === 'ArrowDown' || e.key === 'PageDown' || e.key === 'End' || e.key === ' ') intent();
  }
  /** Back to the newest output, following again (a chat switch, Jump to latest). */
  function pin() {
    held = null;
    if (hasSelection(content.value)) document.getSelection()?.removeAllRanges();
    pinned.value = true;
    requestAnimationFrame(toBottom);
  }
  /**
   * The same chat is about to be redrawn (a lost connection picked back up): a
   * reader who had scrolled up stays there while it refills. Call it before the
   * page is updated. False when they were following, and nothing is held.
   */
  function hold(): boolean {
    if (pinned.value || !scroller.value) return false;
    held = { top: scroller.value.scrollTop, until: performance.now() + HOLD_MS };
    return true;
  }

  onMounted(() => {
    observer = new ResizeObserver(onSize);
    if (scroller.value) observer.observe(scroller.value);
    if (content.value) observer.observe(content.value);
    const el = scroller.value;
    el?.addEventListener('scroll', onScroll, { passive: true });
    el?.addEventListener('wheel', onWheel, { passive: true });
    el?.addEventListener('touchstart', onTouchStart, { passive: true });
    el?.addEventListener('touchmove', onTouchMove, { passive: true });
    el?.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerUp, { passive: true });
    window.addEventListener('keydown', onKey, { passive: true });
  });
  onBeforeUnmount(() => {
    observer?.disconnect();
    const el = scroller.value;
    el?.removeEventListener('scroll', onScroll);
    el?.removeEventListener('wheel', onWheel);
    el?.removeEventListener('touchstart', onTouchStart);
    el?.removeEventListener('touchmove', onTouchMove);
    el?.removeEventListener('pointerdown', onPointerDown);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('keydown', onKey);
  });

  return { pinned, pin, hold, keepPlace };
}
