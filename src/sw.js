// Service worker: makes later visits start without the network.
//
// - /linux/* (emulator, kernel, root filesystem): cache-first, in a cache
//   named after a hash of vendor/linux, so a new guest gets a fresh cache
//   and old and new files are never mixed.
// - App shell, /exercises/*, /harness/*: stale-while-revalidate, in a cache
//   named after the build id.
// - /dl/* (downloads) and anything else: straight to the network.
// - Old caches are deleted on activate.
//
// tools/build.mjs replaces the two placeholders below.
const BUILD_ID = '__BUILD_ID__';
const LINUX_VERSION = '__LINUX_VERSION__';

const PREFIX = 'codeladder-';
const LINUX_CACHE = `${PREFIX}linux-${LINUX_VERSION}`;
const APP_CACHE = `${PREFIX}app-${BUILD_ID}`;

// Paths are relative to the service worker's scope (the site root on
// Cloudflare Pages, but the site also works under a sub-path).
const SCOPE = new URL(self.registration.scope).pathname; // ends with '/'
const scoped = (p) => SCOPE + p.replace(/^\//, '');

const SHELL = ['/', '/app.js', '/styles.css', '/vm-worker.js', '/favicon.svg', '/harness/ladder.h', '/exercises/index.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE);
      // One by one, so a single missing file does not fail the install.
      await Promise.all(
        SHELL.map(async (p) => {
          const url = scoped(p);
          try {
            const res = await fetch(url, { cache: 'reload' });
            if (res.status === 200 && !res.redirected) await cache.put(url, res);
          } catch {
            // offline during install: the runtime cache fills later
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([LINUX_CACHE, APP_CACHE]);
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && !keep.has(name)) await caches.delete(name);
      }
      await self.clients.claim();
    })(),
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  // Revalidate with the server so a new cache never stores a stale file
  // from the HTTP cache (all of /linux/ must come from the same build).
  const res = await fetch(new Request(request, { cache: 'no-cache' }));
  if (res.status === 200 && !res.redirected) {
    const url = new URL(request.url);
    url.search = '';
    await cache.put(url.href, res.clone());
  }
  return res;
}

async function staleWhileRevalidate(event, request, cacheName, key = request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(key);
  const network = fetch(request)
    .then(async (res) => {
      if (res.status === 200 && !res.redirected) await cache.put(key, res.clone());
      return res;
    })
    .catch(() => null);
  if (hit) {
    event.waitUntil(network);
    return hit;
  }
  const res = await network;
  return res ?? new Response('offline', { status: 503, statusText: 'offline' });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE) || url.pathname.endsWith('.map')) return;
  const rel = `/${url.pathname.slice(SCOPE.length)}`;

  if (rel.startsWith('/linux/')) {
    event.respondWith(cacheFirst(request, LINUX_CACHE));
    return;
  }
  // The app uses hash routes, so the shell is always "/". (Cloudflare Pages
  // redirects /index.html to /, and a redirected response must not be
  // served to a navigation, so only "/" itself is cached.)
  if (request.mode === 'navigate') {
    if (rel === '/') event.respondWith(staleWhileRevalidate(event, request, APP_CACHE, SCOPE));
    return;
  }
  if (SHELL.includes(rel) || rel.startsWith('/exercises/') || rel.startsWith('/harness/')) {
    event.respondWith(staleWhileRevalidate(event, request, APP_CACHE, url.pathname));
  }
});
