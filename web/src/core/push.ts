/**
 * "Tell me when an answer is ready": this browser's push subscription. The
 * browser holds it; the server keeps a copy to send to. Shown by public/sw.js.
 */
import { api } from './api.ts';
import { t } from '../i18n/i18n.ts';

const SUBSCRIPTIONS = '/api/push/subscriptions';

type AndroidBridge = { postMessage(action: string): void, onmessage: ((event: MessageEvent<string>) => void) | null };
const android = typeof window === 'undefined' ? undefined : (window as Window & { peykNotifications?: AndroidBridge }).peykNotifications;
const ANDROID = '/api/push/android';
const OPT_IN = 'peyk.android.notifications';
export const browserPush = typeof window !== 'undefined' && !android && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const pushSupported = !!android || browserPush;

// AndroidX exposes the message port only to the configured HTTPS origin.
// Serialize replies and keep the registration token out of browser storage.
let pending: Promise<void> = Promise.resolve();
function native(action: 'enable' | 'status' | 'token'): Promise<string> {
  const result = pending.then(() => new Promise<string>((resolve, reject) => {
    if (!android) return reject(new Error(t('Android notifications unavailable.')));
    const timeout = setTimeout(() => {
      android.onmessage = null;
      reject(new Error(t('Android notification request timed out.')));
    }, 60000);
    android.onmessage = ({ data }) => {
      clearTimeout(timeout);
      android.onmessage = null;
      if (data === 'unavailable') reject(new Error(t('Could not register this device with Firebase.')));
      else if (action !== 'status' && data === 'blocked') reject(new Error(t('Allow notifications for Peyk in Android settings.')));
      else resolve(data);
    };
    android.postMessage(action);
  }));
  pending = result.then(() => {}, () => {});
  return result;
}

async function current(): Promise<PushSubscription | null> {
  if (!pushSupported) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushEnabled(): Promise<boolean> {
  if (android) return localStorage.getItem(OPT_IN) === '1' && await native('status') === 'enabled';
  return browserPush && Notification.permission === 'granted' && (await current()) !== null;
}

export async function enablePush(): Promise<void> {
  if (android) {
    await api.post(ANDROID, { token: await native('enable') });
    localStorage.setItem(OPT_IN, '1');
    return;
  }
  if ((await Notification.requestPermission()) !== 'granted') throw new Error(t('Notifications are blocked for this site in the browser settings.'));
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  const { publicKey } = await api.get<{ publicKey: string }>('/api/push');
  const options = { userVisibleOnly: true, applicationServerKey: publicKey };
  let subscription: PushSubscription;
  try { subscription = await pushManager.subscribe(options); } catch (err) {
    // One made for an earlier server key stands in the way: replace it.
    const old = await pushManager.getSubscription();
    if (!old) throw err;
    await old.unsubscribe();
    subscription = await pushManager.subscribe(options);
  }
  await api.post(SUBSCRIPTIONS, subscription.toJSON());
}

export async function disablePush(): Promise<void> {
  if (android) {
    if (!localStorage.getItem(OPT_IN)) return;
    await api.delWith(ANDROID, { token: await native('token') });
    localStorage.removeItem(OPT_IN);
    return;
  }
  const subscription = await current();
  if (!subscription) return;
  // The browser's end goes first: that alone stops the notifications.
  await subscription.unsubscribe();
  await api.delWith(SUBSCRIPTIONS, { endpoint: subscription.endpoint });
}

/** On start: hands the server this browser's subscription again, in case it lost it. */
export async function syncPush(): Promise<void> {
  if (!(await pushEnabled())) return;
  if (android) {
    await api.post(ANDROID, { token: await native('token') });
    return;
  }
  const subscription = await current();
  if (subscription) await api.post(SUBSCRIPTIONS, subscription.toJSON());
}

/** A tapped notification, with the app already open, names the chat to show. */
export function onNotificationChat(open: (chatId: string) => void): () => void {
  if (!browserPush) return () => {};
  const listen = (e: MessageEvent) => { if (e.data?.type === 'open-chat') open(String(e.data.chatId)); };
  navigator.serviceWorker.addEventListener('message', listen);
  navigator.serviceWorker.startMessages();
  return () => navigator.serviceWorker.removeEventListener('message', listen);
}
