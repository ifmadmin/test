/* ==========================================================================
   Funkkreis – Service Worker
   Läuft im Hintergrund des Browsers und zeigt Push-Benachrichtigungen an,
   auch wenn die App geschlossen ist (z. B. auf dem iPhone-Home-Bildschirm).
   Er speichert bewusst nichts zwischen – die App lädt immer frisch vom Server.
   ========================================================================== */

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** Eine Benachrichtigung ist eingetroffen (der Inhalt wurde vom Browser bereits entschlüsselt). */
self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (e) { /* unerwartetes Format */ }
  const title = data.title || 'Funkkreis';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || 'Neue Nachricht',
    tag: data.tag || 'fk',                 // gleiche Kennung = ältere Benachrichtigung wird ersetzt
    renotify: true,
    icon: 'assets/img/icon-192.png',
    data: { chat_id: data.chat_id || 0 },
  }));
});

/** Benachrichtigung angetippt: App nach vorn holen (oder öffnen) und den Chat zeigen. */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const chatId = (event.notification.data && event.notification.data.chat_id) || 0;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (client.url.indexOf(self.registration.scope) === 0 && 'focus' in client) {
        await client.focus();
        client.postMessage({ type: 'open-chat', chat_id: chatId });
        return;
      }
    }
    await self.clients.openWindow(self.registration.scope + (chatId ? '?chat=' + chatId : ''));
  })());
});
