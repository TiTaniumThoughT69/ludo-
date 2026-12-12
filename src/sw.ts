/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute } from 'workbox-precaching';

declare let self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<{ url: string; revision: string | null }>;
};

self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST || []);

// Handle incoming background Push Notifications
self.addEventListener('push', (event: PushEvent) => {
  let payload: {
    title?: string;
    body?: string;
    icon?: string;
    badge?: string;
    tag?: string;
    url?: string;
    roomCode?: string;
    vibrate?: boolean;
  } = {};

  if (event.data) {
    try {
      payload = event.data.json();
    } catch {
      payload = { title: 'Ludo Star', body: event.data.text() };
    }
  }

  const title = payload.title || 'Ludo Star';
  const options: NotificationOptions & { vibrate?: number[]; renotify?: boolean } = {
    body: payload.body || 'New activity waiting for you!',
    icon: payload.icon || '/pwa-192x192.png',
    badge: payload.badge || '/pwa-192x192.png',
    tag: payload.tag || 'ludo-star-notification',
    renotify: true,
    ...(payload.vibrate !== false ? { vibrate: [150, 75, 150] } : {}),
    data: {
      url: payload.url || '/',
      roomCode: payload.roomCode || '',
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// Handle notification click: focus existing window and optionally direct-open chat if enabled in app settings
self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const baseUrl = (event.notification.data && event.notification.data.url) || '/';
  const directUrl = baseUrl.includes('?') ? `${baseUrl}&openChat=1` : `${baseUrl}?openChat=1`;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('postMessage' in client) {
          client.postMessage({ type: 'OPEN_CHAT_FROM_NOTIFICATION' });
        }
        if ('focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(directUrl);
      }
      return undefined;
    })
  );
});
