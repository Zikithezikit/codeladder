// Service worker: makes later visits start without the network.
//
// - /linux/* (emulator, kernel, root filesystem): cache-first, in a cache
//   named after a hash of vendor/linux. The VM worker asks for every guest
//   file with ?v=<that hash> (src/vm/worker.js), and the site names the
//   Linux that each answer is from in a header (public/_headers). A request
//   for another Linux build, or an answer from one, becomes a 409: after a
//   deploy, a tab that still runs the old Linux would otherwise get files
//   of the new build under the same names (the root filesystem names its
//   files by sequential ids). The page then restarts Linux with the new
//   build (src/vm/client.js). A request without ?v= (the emulator's script,
//   a link to a license) gets whatever the site has.
//   Once Linux is in use, the rest of the guest (boot files and the root
//   filesystem, but of its manual pages only those the lessons name) is
//   cached in the background, so a later visit can boot and compile
//   offline even if the first visit loaded some files before this worker
//   controlled the page. A file outside that list has ten seconds to come:
//   all of Linux stands still while it waits for one.
// - /clangd/* (the C language server, about 13 MB): cache-first, in a cache
//   named after a hash of vendor/clangd. The language server's worker asks
//   for its files with ?v=<that hash> (src/lsp/worker.js); a request for
//   another version goes to the network uncached.
// - App shell (with the fonts), /exercises/*, /harness/*:
//   stale-while-revalidate, in a cache named after the build id. Install
//   caches the shell and every exercise's files (about 0.5 MB), so any
//   exercise opens offline.
// - /dl/* (downloads) and anything else: straight to the network.
// - Old caches are deleted on activate. A new version takes over open tabs
//   at once (skipWaiting); those tabs may still run the previous build's
//   app code, which is the usual single-page-app version skew, except for
//   Linux, which is guarded as described above.
//
// tools/build.mjs replaces the five placeholders below.
const BUILD_ID = '__BUILD_ID__';
const LINUX_VERSION = '__LINUX_VERSION__';
const CLANGD_VERSION = '__CLANGD_VERSION__';
// The files of rootfs/files to cache in the background: [first, last] ids.
const LINUX_FILES = ['__LINUX_FILES__'];
// The font files styles.css uses (their names carry a content hash).
const FONTS = ['__FONTS__'];

const PREFIX = 'codeladder-';
const LINUX_CACHE = `${PREFIX}linux-${LINUX_VERSION}`;
const APP_CACHE = `${PREFIX}app-${BUILD_ID}`;
const CLANGD_CACHE = `${PREFIX}clangd-${CLANGD_VERSION}`;
// Keep in sync with src/vm/worker.js.
const STALE_HEADER = 'X-CodeLadder-Stale-Linux';
const VERSION_HEADER = 'X-CodeLadder-Linux';

// Paths are relative to the service worker's scope (the site root on
// Cloudflare Pages, but the site also works under a sub-path).
const SCOPE = new URL(self.registration.scope).pathname; // ends with '/'
const scoped = (p) => new URL(SCOPE + p.replace(/^\//, ''), self.location.origin).pathname;

const SHELL = ['/', '/app.js', '/styles.css', ...FONTS, '/vm-worker.js', '/lsp-worker.js', '/favicon.svg', '/favicon.png', '/harness/ladder.h', '/exercises/index.json'];
// Guest files outside rootfs/files that a boot needs.
const LINUX_BOOT = ['vm.cfg', 'tinyemu.js', 'tinyemu.wasm', 'bbl64.bin', 'kernel-riscv64.bin', 'rootfs/head'];
const LINUX_FILL_DELAY = 10000; // ms: let the first boot have the network first
const PAGE_TIMEOUT = 10000;     // ms, for a file that is not in LINUX_FILES

/** Run fn over items, at most `limit` at a time. Never rejects. */
async function eachLimited(items, limit, fn) {
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const item = items[next++];
      try {
        await fn(item);
      } catch {
        // offline or missing: the runtime cache fills later
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

/**
 * The response to store for an app file, or null. Cloudflare Pages
 * redirects /x.html to /x (the exercise READMEs), so a redirected response
 * is stored as a plain copy under the name the page asks for. A navigation
 * must never be answered with a redirected response, so those are skipped.
 */
function forAppCache(res, navigation = false) {
  if (res.status !== 200) return null;
  if (!res.redirected) return res;
  if (navigation) return null;
  return new Response(res.body, { status: 200, statusText: res.statusText, headers: res.headers });
}

async function precache(cache, paths, mode) {
  await eachLimited(paths, 6, async (p) => {
    const url = scoped(p);
    const res = forAppCache(await fetch(url, { cache: mode }), url === SCOPE);
    if (res) await cache.put(url, res);
  });
}

/** The files the exercise pages load (src/ui/data.js, loadExercise). */
function exerciseFiles(index) {
  const out = [];
  for (const unit of index?.units ?? []) {
    for (const ex of unit.exercises ?? []) {
      const names = [
        'README.html',
        'Makefile',
        ...Object.values(ex.files ?? {}),
        ...(ex.extra_files ?? []),
        ...(ex.demos ?? []).map((name) => `demo/${name}`),
      ];
      for (const name of names) if (typeof name === 'string') out.push(`/exercises/${ex.slug}/${name}`);
    }
  }
  return out;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(APP_CACHE);
      await precache(cache, SHELL, 'reload');
      // The first visit loads its exercise before this worker controls the
      // page, so that would never be cached; cache them all now.
      try {
        const res = await cache.match(scoped('/exercises/index.json'));
        if (res) await precache(cache, exerciseFiles(await res.json()), 'no-cache');
      } catch {
        // no index: the runtime cache fills later
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([LINUX_CACHE, APP_CACHE, CLANGD_CACHE]);
      for (const name of await caches.keys()) {
        if (name.startsWith(PREFIX) && !keep.has(name)) await caches.delete(name);
      }
      // Not awaited: Firefox asks every worker of the page, and the C
      // assistant's idle threads don't answer. It holds the page's requests
      // until this event is over, and that took a minute.
      self.clients.claim().catch(() => {});
    })(),
  );
});

function guestUrl(rel) {
  return new URL(scoped(`/linux/${rel}`), self.location.origin).href;
}

/** Keep an answer. One the cache can't take (the disk is full, say) still goes to the page. */
async function keep(cache, key, res) {
  try {
    await cache.put(key, res);
  } catch (err) {
    console.warn('not cached:', key, err);
  }
}

/**
 * The kept answer, if it can be read and has anything in it: on a full disk
 * Firefox keeps an empty file, and the put reports no error.
 */
async function kept(cache, key, options) {
  const hit = await cache?.match(key, options).catch(() => null);
  const size = await hit?.clone().arrayBuffer().then((b) => b.byteLength, () => 0);
  return size ? hit : null;
}

/** Whether the site was deployed again, with another Linux, since this worker started. */
const isOtherLinux = (res) => (res.headers.get(VERSION_HEADER) ?? LINUX_VERSION) !== LINUX_VERSION;

/** fetch() of a whole file, or 408 after ms: the VM worker doesn't try again after a 4xx. */
async function fetchWithin(request, ms) {
  const signal = AbortSignal.timeout(ms);
  try {
    const res = await fetch(new Request(request, { signal }));
    return new Response(await res.arrayBuffer(), res);
  } catch (err) {
    if (!signal.aborted) throw err;
    return new Response(null, { status: 408 });
  }
}

async function cacheFirst(event, cacheName, timeout = 0) {
  const { request } = event;
  const cache = await caches.open(cacheName).catch(() => null);
  const hit = await kept(cache, request, { ignoreSearch: true });
  if (hit) return hit;
  // Revalidate with the server so a new cache never stores a stale file
  // from the HTTP cache (all of /linux/ must come from the same build).
  const fresh = new Request(request, { cache: 'no-cache' });
  const res = await (timeout ? fetchWithin(fresh, timeout) : fetch(fresh));
  const url = new URL(request.url);
  if (isOtherLinux(res)) {
    // import(), which loads the emulator, only knows that a 409 failed. The
    // next file it needs names its Linux, and the VM worker understands.
    return url.searchParams.has('v') ? staleLinux(event) : res;
  }
  if (res.status === 200 && !res.redirected) {
    url.search = '';
    await keep(cache, url.href, res.clone());
  }
  return res;
}

// Cache what the guest has not fetched through this worker yet: the boot
// files and LINUX_FILES. Once per worker start.
let linuxFill = null;

async function fillLinuxCache() {
  await new Promise((resolve) => setTimeout(resolve, LINUX_FILL_DELAY));
  const cache = await caches.open(LINUX_CACHE);
  const files = [];
  for (const [first, last] of LINUX_FILES) {
    for (let id = first; id <= last; id++) files.push(`rootfs/files/${id.toString(16).padStart(16, '0')}`);
  }
  let gone = false; // the network no longer has this cache's files
  await eachLimited([...LINUX_BOOT, ...files], 2, async (rel) => {
    const url = guestUrl(rel);
    if (gone || (await kept(cache, url))) return;
    const res = await fetch(url, { cache: 'no-cache' });
    if (isOtherLinux(res)) gone = true;
    else if (res.status === 200 && !res.redirected) await cache.put(url, res);
  });
}

/** Whether a path is a file that fillLinuxCache leaves out: a manual page, of 45 KB at most. */
function isLeftOut(rel) {
  const id = parseInt(/^\/linux\/rootfs\/files\/([0-9a-f]{16})$/.exec(rel)?.[1], 16);
  return id > 0 && !LINUX_FILES.some(([first, last]) => first <= id && id <= last);
}

let updateChecked = false;

function staleLinux(event) {
  // If this worker is the outdated side, let its successor take over.
  if (!updateChecked) {
    updateChecked = true;
    event.waitUntil(self.registration.update().catch(() => {}));
  }
  return new Response('This Linux build is no longer on the site.', {
    status: 409,
    statusText: 'Conflict',
    headers: { 'Content-Type': 'text/plain', [STALE_HEADER]: '1', 'Cache-Control': 'no-store' },
  });
}

async function staleWhileRevalidate(event, request, cacheName, key = request) {
  const cache = await caches.open(cacheName).catch(() => null);
  const hit = await kept(cache, key);
  const network = fetch(request)
    .then(async (res) => {
      const copy = forAppCache(res.clone(), request.mode === 'navigate');
      if (copy) await keep(cache, key, copy);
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
    const version = url.searchParams.get('v');
    if (version && version !== LINUX_VERSION) {
      event.respondWith(staleLinux(event));
      return;
    }
    event.respondWith(cacheFirst(event, LINUX_CACHE, isLeftOut(rel) ? PAGE_TIMEOUT : 0));
    if (!linuxFill) {
      linuxFill = fillLinuxCache().catch(() => {
        linuxFill = null; // try again on a later request
      });
      event.waitUntil(linuxFill);
    }
    return;
  }
  if (rel.startsWith('/clangd/')) {
    // clangd's thread workers load clangd.js without ?v=, from the same build.
    const version = url.searchParams.get('v');
    if (!version || version === CLANGD_VERSION) event.respondWith(cacheFirst(event, CLANGD_CACHE));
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
