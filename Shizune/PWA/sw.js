const CACHE = 'shizune-pwa-0.7.2';
const ASSETS = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest', './version.json', './icon.svg', './apple-touch-icon.png', './icon-192.png', './icon-512.png', './tsunade.png', './health-healthy.png', './health-degraded.png', './health-critical.png'];
// Without skipWaiting, the previous version kept answering until every Shizune tab
// was closed: reloading the page never showed the update.
self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
    .then(() => self.clients.claim())
));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(fetch(event.request, { cache: 'no-store' }));
    return;
  }
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});
