// Offline copy of the dashboard and its last-seen data. The network always wins
// when it answers, so a deploy or a data refresh is never hidden by the cache.
const CACHE = 'qqqq-v2';
const FILES = [
  './', 'embed.html', 'app.js', 'lib/analytics.js', 'styles.css', 'manifest.json', 'icon.svg',
  'data/holdings.json', 'data/monthly-allocations.json', 'data/changes.json',
  'data/price-history.json', 'data/refresh-status.json',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Live quotes must fail when offline rather than replay an old answer as new.
  if (request.method !== 'GET' || url.origin !== self.location.origin
    || url.pathname.startsWith('/api/')) return;

  // Data is requested as ?t=<now> and views as ?sort=..., so store by path alone.
  const key = url.origin + url.pathname;
  event.respondWith(
    fetch(request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(key, copy)));
      }
      return res;
    }).catch(async () => (await caches.match(key)) || Response.error())
  );
});
