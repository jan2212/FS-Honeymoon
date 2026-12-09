// Offline support.
// - Encrypted files in data/f/ never change (the name changes with the content), so cache-first.
// - Everything else is network-first with a short timeout, falling back to the cache.
//   That way updates arrive as soon as there's signal, and the site still opens without it.
const CACHE = 'fs-honeymoon-v2';
const SHELL = ['./', 'index.html', 'assets/styles.css', 'assets/app.js', 'assets/icon.svg', 'manifest.webmanifest', 'data/bundle.json'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {})).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const timeout = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Map tiles: don't cache, there are too many.
  if (/tile|basemaps|maptiler|stadiamaps/.test(url.hostname)) return;
  // Google sign-in and the Apps Script key server: always straight to the network.
  if (/(^|\.)(accounts\.google\.com|script\.google\.com|script\.googleusercontent\.com)$/.test(url.hostname)) return;

  if (url.origin === location.origin && url.pathname.includes('/data/f/')) {
    e.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      })),
    );
    return;
  }

  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await Promise.race([fetch(req), timeout(url.pathname.endsWith('bundle.json') ? 6000 : 4000)]);
      if (res.ok || res.type === 'opaque') cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return cache.match('index.html');
      throw err;
    }
  })());
});
