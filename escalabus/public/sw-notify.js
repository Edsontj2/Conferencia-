/* Push do EscalaBus: mostra o aviso (mesmo com o app fechado) e, ao tocar, abre a página do aviso. */
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.title || 'EscalaBus', {
    body: d.body || '', tag: d.tag || 'escalabus', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: d.url || '/' },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || '/', self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) {
      if (c.url.startsWith(self.location.origin) && !c.url.includes('/func') && 'focus' in c) { c.navigate(url); return c.focus(); }
    }
    return self.clients.openWindow(url);
  }));
});
/* Ao instalar esta versão, apaga as notificações repetidas deixadas pela versão anterior do app. */
self.addEventListener('activate', (event) => {
  event.waitUntil(self.registration.getNotifications().then((ns) => ns.forEach((n) => n.close())).catch(() => {}));
});
