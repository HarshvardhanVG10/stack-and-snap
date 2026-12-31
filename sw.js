// Stack & Snap service worker -- offline play + fast loads.
//
// Scope: same-origin GET requests ONLY. Firebase / Google / gstatic traffic is never
// intercepted (everything cross-origin falls straight through to the network).
//
// Strategies
//   * navigations and same-origin .js/.css/.html/.webmanifest  -> network-first, cache fallback
//     (a fresh HTML page must never be paired with stale cached JS)
//   * img/, fonts/, vendor/                                    -> cache-first
//     (immutable-ish; BUMP `VERSION` below whenever any of those files change)
const VERSION = 'v3.0';
const CACHE = 'snap-' + VERSION;

// Install fails if these cannot be fetched.
const REQUIRED = [
  './',
  'index.html',
  'play.html'
];

// Best effort: one missing/failed file must not abort the whole install.
const OPTIONAL = [
  'privacy.html',
  'firebase-config.js',
  'manifest.webmanifest',
  'js/home.js',
  'js/home-auth.js',
  'js/leaderboard.js',
  'js/game.js',
  'js/play-auth.js',
  'vendor/matter-0.19.0.min.js',
  'fonts/fonts.css',
  'fonts/baloo-2-latin-600.woff2',
  'fonts/baloo-2-latin-800.woff2',
  'img/bg.png',
  'img/kid_calm.png',
  'img/kid_worried.png',
  'img/kid_panic.png',
  'img/mom.png',
  'img/icon-192.png',
  'img/icon-512.png',
  'img/icon-maskable-512.png'
];

// How long network-first waits before serving an already-cached copy (flaky mobile data).
const NETWORK_TIMEOUT_MS = 4000;

const CACHE_FIRST_DIRS = ['img/', 'fonts/', 'vendor/'];
const NETWORK_FIRST_EXT = /\.(?:js|mjs|css|html|webmanifest)$/i;

const cacheable = (res) => !!res && res.ok && res.type === 'basic';

// GitHub Pages marks everything max-age=600, and the browser would then reuse a script/stylesheet from its
// in-memory cache for 10 minutes WITHOUT asking this service worker -- i.e. a fresh HTML page could run
// stale JS. Re-label network-first responses 'no-cache' so every load comes back through networkFirst().
function revalidating(res) {
  if (!res || res.type !== 'basic' || !res.ok) return res;
  const headers = new Headers(res.headers);
  headers.set('Cache-Control', 'no-cache');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function precache(cache, url) {
  const res = await fetch(new Request(url, { cache: 'reload' }));   // bypass the HTTP cache
  if (!cacheable(res)) throw new Error('precache failed: ' + url + ' (' + res.status + ')');
  await cache.put(url, res);
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    try {
      await Promise.all(REQUIRED.map((u) => precache(cache, u)));    // rejects -> install fails -> old SW keeps running
    } catch (err) {
      await caches.delete(CACHE);                                    // don't leave a half-filled cache behind
      throw err;
    }
    await Promise.allSettled(OPTIONAL.map((u) => precache(cache, u)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Path of `url` relative to the SW scope, e.g. 'img/bg.png' ('' for the scope root).
function scopePath(url) {
  const base = new URL(self.registration.scope).pathname;
  return url.pathname.startsWith(base) ? url.pathname.slice(base.length) : null;
}

async function networkFirst(e, req, key, isNav) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(key, { ignoreSearch: isNav });
  // 'no-cache' = always revalidate with the server (a 304 is cheap); GitHub Pages sends max-age=600.
  const net = fetch(req, { cache: 'no-cache' }).then((res) => {
    if (cacheable(res)) e.waitUntil(cache.put(key, res.clone()).catch(() => {}));
    return revalidating(res);
  });
  if (!cached) {
    try { return await net; }
    catch (err) {
      if (isNav) { const home = await cache.match('index.html'); if (home) return revalidating(home); }
      throw err;
    }
  }
  e.waitUntil(net.catch(() => {}));                                   // let a slow update finish in the background
  let fallback = null;                                                // one Response object, whichever branch wins
  const useCached = () => fallback || (fallback = revalidating(cached));
  return Promise.race([
    net.catch(useCached),                                             // offline / failed -> cached copy
    new Promise((resolve) => setTimeout(() => resolve(useCached()), NETWORK_TIMEOUT_MS))
  ]);
}

async function cacheFirst(e, req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (cacheable(res)) e.waitUntil(cache.put(req, res.clone()).catch(() => {}));
  return res;
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;                    // never touch Firebase/Google/CDN traffic

  const path = scopePath(url);
  if (path === null) return;                                          // outside our scope

  const isNav = req.mode === 'navigate' || req.destination === 'document';
  if (isNav) {
    // key by path only so play.html?x=1 shares one cache entry with play.html
    e.respondWith(networkFirst(e, req, new Request(url.origin + url.pathname), true));
    return;
  }
  if (CACHE_FIRST_DIRS.some((d) => path.startsWith(d))) {
    e.respondWith(cacheFirst(e, req));
    return;
  }
  if (NETWORK_FIRST_EXT.test(url.pathname)) {
    e.respondWith(networkFirst(e, req, req, false));
    return;
  }
  // anything else: let the browser handle it normally
});
