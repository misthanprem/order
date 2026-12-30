/* Prem Misthan Bhandar — push notification service worker (admin + customer dono).
   Ye file admin.html aur index.html ke SAME folder mein upload karni hai
   (customer: https://misthanprem.github.io/order/firebase-messaging-sw.js,
   admin: https://misthanprem.github.io/admin/firebase-messaging-sw.js).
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

// App band/background mein ho tab ye chalega. Worker ab webpush.notification
// payload bhejta hai (iOS band-app push ke liye zaroori) — use browser/Firebase
// SDK khud dikha deta hai, isliye yahan dobara showNotification karne se
// duplicate aayega. Sirf purane data-only message par yahan se dikhao.
messaging.onBackgroundMessage((payload) => {
  if (payload && payload.notification) return;
  const d = (payload && payload.data) || {};
  const isCustomer = d.audience === 'customer';
  const title = d.title || (isCustomer ? 'Prem Misthan Bhandar' : '🔔 Naya Order! Prem Misthan Bhandar');
  const options = {
    body: d.body || (isCustomer ? 'Aapke order ka status badla hai' : 'Naya order aaya hai — admin kholo'),
    icon: isCustomer ? 'play-store-icon-512.png' : 'admin-icon-512.png',
    badge: isCustomer ? 'play-store-icon-512.png' : 'admin-icon-512.png',
    ...(d.image ? { image: d.image } : {}),
    tag: d.tag || (isCustomer ? 'pmb-order-status' : 'pmb-new-order'),
    renotify: true,
    requireInteraction: d.requireInteraction ? d.requireInteraction === 'true' : !isCustomer,
    vibrate: isCustomer ? [200, 100, 200] : [400, 150, 400, 150, 600],
    data: { url: d.url || (isCustomer ? './#orders' : './'), orderKey: d.orderKey || '' }
  };
  self.registration.showNotification(title, options);
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const fallback = self.registration.scope.includes('/admin/') ? './' : './#orders';
  const target = new URL((event.notification.data && event.notification.data.url) || fallback, self.registration.scope).href;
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
