/* ColiGo Firebase Cloud Messaging + PWA service worker */
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyCeFGaIbYsXxqjCAJZsUNlc-oPf-ynbcyI",
  authDomain: "coligo-6f541.firebaseapp.com",
  projectId: "coligo-6f541",
  storageBucket: "coligo-6f541.firebasestorage.app",
  messagingSenderId: "175843413521",
  appId: "1:175843413521:web:c7cffec5d4677a73b26bb0"
});

const messaging = firebase.messaging();
messaging.onBackgroundMessage((payload) => {
  const title = payload?.notification?.title || 'ColiGo';
  const options = {
    body: payload?.notification?.body || 'Vous avez une nouvelle notification.',
    data: { link: payload?.data?.link || 'https://diantoboubacar0-design.github.io/Coligo/client/?page=notifications' },
    tag: payload?.data?.notification_id || 'coligo-notification',
    renotify: false
  };
  return self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = event.notification?.data?.link || 'https://diantoboubacar0-design.github.io/Coligo/client/?page=notifications';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});

/* PWA offline shell: cache only verified current app assets. */
const COLIGO_PWA_CACHE = 'coligo-pwa-shell-v9';
const COLIGO_APP_ROOT = new URL('./', self.location.href);
const COLIGO_APP_HOME = new URL('index.html', COLIGO_APP_ROOT).href;
const COLIGO_PRECACHE = [
  COLIGO_APP_ROOT.href,
  COLIGO_APP_HOME,
  new URL('manifest.webmanifest?v=20270101-6', COLIGO_APP_ROOT).href,
  new URL('icons/coligo-official.svg?v=20270101-6', COLIGO_APP_ROOT).href,
  new URL('icons/coligo-official-192.png?v=20270101-6', COLIGO_APP_ROOT).href,
  new URL('icons/coligo-official-512.png?v=20270101-6', COLIGO_APP_ROOT).href
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(COLIGO_PWA_CACHE);
    await cache.addAll(COLIGO_PRECACHE);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('coligo-pwa-') && key !== COLIGO_PWA_CACHE).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (['/rest/v1/', '/auth/v1/', '/functions/v1/'].some((part) => url.pathname.includes(part))) return;

  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && response.type === 'basic') {
          const cache = await caches.open(COLIGO_PWA_CACHE);
          await cache.put(request, response.clone());
        }
        return response;
      } catch {
        return await caches.match(request) || await caches.match(COLIGO_APP_HOME) || Response.error();
      }
    })());
    return;
  }

  if (/\.(?:css|js|mjs|svg|png|webp|jpg|jpeg|ico|woff2?|webmanifest)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(COLIGO_PWA_CACHE);
      const cached = await cache.match(request);
      const refresh = fetch(request).then(async (response) => {
        if (response.ok && response.type === 'basic') await cache.put(request, response.clone());
        return response;
      });
      if (cached) {
        event.waitUntil(refresh.catch(() => {}));
        return cached;
      }
      try { return await refresh; } catch { return Response.error(); }
    })());
  }
});
