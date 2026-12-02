/**
 * "Install app": Chrome on Android (and desktop) hands the page an install
 * prompt once, early, as `beforeinstallprompt`. It is kept here, so the sidebar
 * can offer it later, when the person is signed in and looking. Once it is
 * installed, or turned down, the offer goes and stays gone.
 */
import { computed, ref } from 'vue';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISSED_KEY = 'tinywebui.install.dismissed';

let dismissedBefore = false;
try { dismissedBefore = Boolean(localStorage.getItem(DISMISSED_KEY)); } catch { /* an offer, not a setting */ }

const pending = ref<InstallPromptEvent | null>(null);
const dismissed = ref(dismissedBefore);

/** True while the browser can install the app and the person has not said no. */
export const canInstall = computed(() => pending.value !== null && !dismissed.value && !isInstalledApp());

/** Opened from the home screen icon, so plainly installed already. */
function isInstalledApp(): boolean {
  return matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches;
}

/** Called once from main.ts, before the event can fire. */
export function watchInstall(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Keep it for our own button instead of the browser's mini bar.
    e.preventDefault();
    pending.value = e as InstallPromptEvent;
  });
  window.addEventListener('appinstalled', () => { pending.value = null; });
}

export function dismissInstall(): void {
  dismissed.value = true;
  try { localStorage.setItem(DISMISSED_KEY, '1'); } catch { /* as above */ }
}

export async function installApp(): Promise<void> {
  const event = pending.value;
  if (!event) return;
  // An event can be used once, whatever the answer.
  pending.value = null;
  await event.prompt();
  const { outcome } = await event.userChoice;
  if (outcome === 'dismissed') dismissInstall();
}
