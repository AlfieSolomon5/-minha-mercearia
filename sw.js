// Guarda a casca da app para abrir depressa. Os dados vêm sempre do Supabase.
// Primeiro tenta a rede, para a família ter sempre a versão mais recente.
const CACHE = 'mercearia-v4';
const SHELL = ['/', '/index.html', '/style.css', '/script.js', '/fatura.js', '/manifest.webmanifest', '/icons/icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('/index.html')))
  );
});

self.addEventListener('push', e => {
  let d = {title:'Minha Mercearia', body:''};
  try { d = e.data.json(); } catch (x) {}
  e.waitUntil(self.registration.showNotification(d.title || 'Minha Mercearia', {
    body:d.body || '',
    icon:d.icon || '/icons/icon-192.png',
    badge:'/icons/icon-192.png',
    tag:d.tag || 'validade',
    data:d.data || {}
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({type:'window', includeUncontrolled:true}).then(list => list.length ? list[0].focus() : clients.openWindow('/')));
});
