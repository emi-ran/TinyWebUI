// Push notifications only: nothing is cached and no request is intercepted.
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    const data = event.data?.json() ?? {};
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Someone looking at the app already sees the answer arrive.
    if (windows.some((w) => w.visibilityState === 'visible')) return;
    await self.registration.showNotification(data.title || 'Peyk', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      // One notification per chat; a newer answer replaces the older and still sounds.
      tag: data.chatId || 'peyk',
      renotify: true,
      data: { chatId: data.chatId }
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const chatId = event.notification.data?.chatId;
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow(chatId ? `/?chat=${encodeURIComponent(chatId)}` : '/');
    await open.focus();
    if (chatId) open.postMessage({ type: 'open-chat', chatId });
  })());
});
