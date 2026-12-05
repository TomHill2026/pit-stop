// Service worker: nothing is stored. It exists so browsers treat Pit Stop as an installable app,
// and it makes the browser check with the server for a newer copy of the app's own files on every load.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const own = new URL(e.request.url).origin === self.location.origin;
  e.respondWith(own ? fetch(e.request, { cache: 'no-cache' }).catch(() => fetch(e.request)) : fetch(e.request));
});
