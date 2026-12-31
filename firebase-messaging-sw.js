/* ColiGo Firebase Cloud Messaging service worker */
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
