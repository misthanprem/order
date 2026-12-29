/* Prem Misthan Bhandar — push notification service worker (admin + customer dono).
   Ye file admin.html aur index.html ke SAME folder mein upload karni hai
   (jaise https://misthanprem.github.io/order/firebase-messaging-sw.js).
   Firebase web config public hota hai — isme koi secret/server key NAHI hai. */
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.2/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDRfN2fWTJHSbLXOuoGSnQuU09MYdRDdVk',
  authDomain: 'abod-prem-misthan.firebaseapp.com',
  databaseURL: 'https://abod-prem-misthan-default-rtdb.asia-southeast1.firebasedatabase.app',
  projectId: 'abod-prem-misthan',
  storageBucket: 'abod-prem-misthan.firebasestorage.app',
  messagingSenderId: '165608824588',
  appId: '1:165608824588:web:73aaf7264c44f21fb17329'
});

const messaging = firebase.messaging();

// App band/background mein ho tab ye chalega. Worker data-only message bhejta hai,
// isliye notification yahin se dikhana hai (duplicate nahi hoga).
messaging.onBackgroundMessage((payload) => {
  const d = (payload && payload.data) || {};
  const isCustomer = d.audience === 'customer';
  const title = d.title || (isCustomer ? 'Prem Misthan Bhandar' : '🔔 Naya Order! Prem Misthan Bhandar');
  const options = {
    body: d.body || (isCustomer ? 'Aapke order ka status badla hai' : 'Naya order aaya hai — admin kholo'),
    icon: 'play-store-icon-512.png',
    badge: 'play-store-icon-512.png',
    tag: d.tag || (isCustomer ? 'pmb-order-status' : 'pmb-new-order'),
    renotify: true,
    requireInteraction: d.requireInteraction ? d.requireInteraction === 'true' : !isCustomer,
    vibrate: isCustomer ? [200, 100, 200] : [400, 150, 400, 150, 600],
    data: { url: d.url || (isCustomer ? './#orders' : 'admin.html'), orderKey: d.orderKey || '' }
  };
  self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || 'admin.html', self.registration.scope).href;
  const targetPath = new URL(target).pathname;
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        try {
          if (new URL(client.url).pathname === targetPath && 'focus' in client) {
            if ('navigate' in client) client.navigate(target).catch(() => null);
            return client.focus();
          }
        } catch (_) {}
      }
      if (clients.openWindow) return clients.openWindow(target);
      return undefined;
    })
  );
});

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(clients.claim()));
