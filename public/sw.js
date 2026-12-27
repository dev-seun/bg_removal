/*
 * Service worker: keeps the AI model files on the visitor's device permanently,
 * so they are downloaded only once — even after the browser's normal HTTP cache is cleared.
 * Bump CACHE_NAME if you change model versions.
 */
const CACHE_NAME = 'bg-model-v1';
const isModelFile = (url) =>
  url.includes('/@imgly/background-removal-data/') || new URL(url).pathname.startsWith('/models/');

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('bg-model-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || !isModelFile(req.url)) return;
  // The page's own model download (cache: 'no-store') stores files itself
  if (req.cache === 'no-store') return;
  event.respondWith(
    caches.open(CACHE_NAME).then(async (cache) => {
      const hit = await cache.match(req.url);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req.url, res.clone()).catch(() => {});
      return res;
    })
  );
});
