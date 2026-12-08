/**
 * "Tell me when an answer is ready": this browser's push subscription. The
 * browser holds it; the server keeps a copy to send to. Shown by public/sw.js.
 */
import { api } from './api.ts';

const SUBSCRIPTIONS = '/api/push/subscriptions';

export const pushSupported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

async function current(): Promise<PushSubscription | null> {
  if (!pushSupported) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

export async function pushEnabled(): Promise<boolean> {
  return pushSupported && Notification.permission === 'granted' && (await current()) !== null;
}

export async function enablePush(): Promise<void> {
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Notifications are blocked for this site in the browser settings.');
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
  const subscription = await current();
  if (!subscription) return;
  // The browser's end goes first: that alone stops the notifications.
  await subscription.unsubscribe();
  await api.delWith(SUBSCRIPTIONS, { endpoint: subscription.endpoint });
}

/** On start: hands the server this browser's subscription again, in case it lost it. */
export async function syncPush(): Promise<void> {
  if (!(await pushEnabled())) return;
  const subscription = await current();
  if (subscription) await api.post(SUBSCRIPTIONS, subscription.toJSON());
}

/** A tapped notification, with the app already open, names the chat to show. */
export function onNotificationChat(open: (chatId: string) => void): () => void {
  if (!pushSupported) return () => {};
  const listen = (e: MessageEvent) => { if (e.data?.type === 'open-chat') open(String(e.data.chatId)); };
  navigator.serviceWorker.addEventListener('message', listen);
  navigator.serviceWorker.startMessages();
  return () => navigator.serviceWorker.removeEventListener('message', listen);
}
