/** How many feedback messages no admin has opened: the sidebar's red mark. */
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { api } from '../core/api.ts';
import type { FeedbackUnreadReply } from '../../../shared/feedback.ts';

const EVERY_MS = 60_000;

export const useFeedback = defineStore('feedback', () => {
  const unread = ref(0);

  async function refresh() {
    try { unread.value = (await api.get<FeedbackUnreadReply>('/api/admin/feedback/unread')).unread; }
    catch { /* asked again on the next round */ }
  }

  /** For an admin: now, every minute, and on coming back to the page. Returns the way to stop. */
  function watch() {
    const look = () => { if (document.visibilityState === 'visible') void refresh(); };
    look();
    const timer = setInterval(look, EVERY_MS);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }

  return { unread, refresh, watch };
});
