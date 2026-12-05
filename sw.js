/* Service worker sederhana: supaya bisa dipasang sebagai aplikasi. Selalu ambil versi terbaru dari internet;
   salinan hanya dipakai saat sedang offline. Data dashboard (server Apps Script) tidak pernah disimpan di sini. */
var CACHE = 'kra-v1';
self.addEventListener('install', function (e) { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function (e) {
  var u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.indexOf(self.registration.scope.replace(location.origin, '')) !== 0) return;
  e.respondWith(fetch(e.request).then(function (r) {
    if (r.ok) { var c = r.clone(); caches.open(CACHE).then(function (k) { k.put(e.request, c); }); }
    return r;
  }).catch(function () { return caches.match(e.request); }));
});
