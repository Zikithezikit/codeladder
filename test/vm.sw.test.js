// src/sw.js (the service worker) in a node:vm sandbox with stand-ins for
// the Cache Storage API, fetch() and the worker's global scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../src/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://site.test';

class FakeCache {
  constructor() {
    this.entries = new Map(); // url without query (when stored so) -> Response
  }
  static key(req) {
    return typeof req === 'string' ? new URL(req, ORIGIN).href : req.url;
  }
  async match(req, { ignoreSearch = false } = {}) {
    let key = FakeCache.key(req);
    if (ignoreSearch) {
      const u = new URL(key);
      u.search = '';
      key = u.href;
    }
    return this.entries.get(key)?.clone();
  }
  async put(req, res) {
    this.entries.set(FakeCache.key(req), res);
  }
}

class FakeCaches {
  constructor() {
    this.map = new Map();
  }
  async open(name) {
    if (!this.map.has(name)) this.map.set(name, new FakeCache());
    return this.map.get(name);
  }
  async keys() {
    return [...this.map.keys()];
  }
  async delete(name) {
    return this.map.delete(name);
  }
}

/** The path of a file of the root filesystem. */
const guest = (id) => `/linux/rootfs/files/${id.toString(16).padStart(16, '0')}`;

/**
 * Load the service worker. files: path -> body served by the "network", or
 * a function of the request; site.linux: the version it names on every
 * answer for /linux/ (none: it names none). Returns the handlers plus what
 * happened.
 */
function loadSW({
  files = {}, site = {}, build = 'b1', linux = 'L1', linuxFiles = [], fonts = [], fillDelay = 0, pageTimeout = 1e4, cacheNames = [],
  claim = async () => {},
} = {}) {
  const handlers = {};
  const log = { fetches: [], updates: 0, skipWaiting: 0, claims: 0 };
  const caches = new FakeCaches();
  for (const name of cacheNames) caches.map.set(name, new FakeCache());
  const self = {
    registration: { scope: `${ORIGIN}/`, update: async () => void log.updates++ },
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type, fn) => (handlers[type] = fn),
    skipWaiting: async () => void log.skipWaiting++,
    clients: { claim: () => (log.claims++, claim()) },
  };
  const fetch = async (req, init = {}) => {
    const url = new URL(typeof req === 'string' ? req : req.url, ORIGIN);
    log.fetches.push({ path: url.pathname + url.search, cache: init.cache ?? req.cache });
    const headers = site.linux && url.pathname.startsWith('/linux/') ? { 'X-CodeLadder-Linux': site.linux } : {};
    const body = files[url.pathname];
    if (typeof body === 'function') return body(req);
    return body === undefined ? new Response('missing', { status: 404, headers }) : new Response(body, { headers });
  };
  const code = SOURCE.replaceAll('__BUILD_ID__', build)
    .replaceAll('__LINUX_VERSION__', linux)
    .replace("['__LINUX_FILES__']", JSON.stringify(linuxFiles))
    .replace("'__FONTS__'", fonts.map((f) => `'${f}'`).join(', '))
    .replace(/const LINUX_FILL_DELAY = \d+;/, `const LINUX_FILL_DELAY = ${fillDelay};`)
    .replace(/const PAGE_TIMEOUT = \d+;/, `const PAGE_TIMEOUT = ${pageTimeout};`);
  // A long fill delay must not keep the test process alive.
  const timer = (fn, ms) => {
    const t = setTimeout(fn, ms);
    if (ms > 1000) t.unref();
    return t;
  };
  const console = { warn() {} };
  vm.runInNewContext(code, { self, caches, fetch, Response, Request, URL, AbortSignal, setTimeout: timer, Promise, console });
  return { handlers, log, caches };
}

/** Dispatch a fetch event; resolves with the response (or null) and the waitUntil promises. */
async function dispatchFetch(sw, path, init) {
  const request = new Request(`${ORIGIN}${path}`, init);
  let response = null;
  const waits = [];
  sw.handlers.fetch({
    request,
    respondWith: (p) => (response = p),
    waitUntil: (p) => waits.push(p),
  });
  return { response: response && (await response), waits };
}

async function dispatch(sw, type) {
  let done;
  sw.handlers[type]({ waitUntil: (p) => (done = p) });
  await done;
}

test('a guest file of another Linux build is refused with 409, never fetched', async () => {
  const sw = loadSW({ files: { '/linux/rootfs/files/0000000000000034': 'new' } });
  const { response, waits } = await dispatchFetch(sw, '/linux/rootfs/files/0000000000000034?v=OLD');
  assert.equal(response.status, 409);
  assert.equal(response.headers.get('X-CodeLadder-Stale-Linux'), '1');
  assert.equal(sw.log.fetches.length, 0);
  await Promise.all(waits);
  assert.equal(sw.log.updates, 1, 'checks for a newer service worker');
  await dispatchFetch(sw, '/linux/vm.cfg?v=OLD');
  assert.equal(sw.log.updates, 1, 'only once');
});

test('after a deploy of another Linux, its files are refused with 409 and not kept', async () => {
  const site = { linux: 'L1' };
  const files = { [guest(1)]: 'file list', [guest(2)]: 'busybox', [guest(3)]: 'chmod.1' };
  const sw = loadSW({ files, site, linuxFiles: [[1, 2]] });
  await Promise.all((await dispatchFetch(sw, `${guest(2)}?v=L1`)).waits);
  site.linux = 'L2';
  files[guest(3)] = 'chgrp.1';
  for (const id of [3, 4]) { // and one that the new Linux does not have
    const { response, waits } = await dispatchFetch(sw, `${guest(id)}?v=L1`);
    assert.equal(response.status, 409);
    assert.equal(response.headers.get('X-CodeLadder-Stale-Linux'), '1');
    await Promise.all(waits);
  }
  assert.equal(sw.log.updates, 1, 'checks for a newer service worker');
  const cache = await sw.caches.open('codeladder-linux-L1');
  assert.deepEqual([...cache.entries.keys()], [`${ORIGIN}${guest(2)}`, `${ORIGIN}${guest(1)}`]);
  const { response } = await dispatchFetch(sw, `${guest(2)}?v=L1`);
  assert.equal(await response.text(), 'busybox', 'what it has goes on working');
});

test('a request that names no Linux gets what the site has, which is not kept if it is another', async () => {
  const files = { '/linux/tinyemu.js': 'the new emulator', '/linux/SOURCES.md': 'the new sources' };
  const sw = loadSW({ files, site: { linux: 'L2' }, fillDelay: 1e9 });
  for (const [path, body] of Object.entries(files)) {
    const { response } = await dispatchFetch(sw, path);
    assert.equal(response.status, 200, `${path}: import() could not read a 409`);
    assert.equal(await response.text(), body);
  }
  assert.equal((await sw.caches.open('codeladder-linux-L1')).entries.size, 0);
  const { response } = await dispatchFetch(sw, '/linux/tinyemu.wasm?v=L1');
  assert.equal(response.status, 409, 'the next file says that the site was updated');
});

test('a manual page that stalls is given up with 408; a file of the background list is waited for', { timeout: 5000 }, async (t) => {
  const alive = setInterval(() => {}, 1000); // the timers of AbortSignal.timeout() don't keep Node running
  t.after(() => clearInterval(alive));
  const never = ({ signal }) => new Promise((ok, fail) => signal.addEventListener('abort', () => fail(signal.reason)));
  const halfway = ({ signal }) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(2));
      signal.addEventListener('abort', () => c.error(signal.reason));
    },
  }));
  const late = async ({ signal }) => {
    await new Promise((ok) => setTimeout(ok, 60));
    signal.throwIfAborted();
    return new Response('late');
  };
  const refused = async () => { throw new TypeError('Failed to fetch'); };
  const files = { [guest(1)]: late, [guest(2)]: never, [guest(3)]: halfway, [guest(4)]: refused, [guest(5)]: 'strlen.3' };
  const sw = loadSW({ files, linuxFiles: [[1, 1]], fillDelay: 1e9, pageTimeout: 20 });
  const ask = async (id) => (await dispatchFetch(sw, `${guest(id)}?v=L1`)).response;
  assert.equal(await (await ask(1)).text(), 'late');
  assert.equal((await ask(2)).status, 408);
  assert.equal((await ask(3)).status, 408);
  await assert.rejects(ask(4), TypeError, 'the VM worker tries again');
  assert.equal(await (await ask(5)).text(), 'strlen.3');
  const cache = await sw.caches.open('codeladder-linux-L1');
  assert.deepEqual([...cache.entries.keys()], [1, 5].map((id) => `${ORIGIN}${guest(id)}`));
});

test('guest files of this build are cached first, without the version query', async () => {
  const sw = loadSW({ files: { '/linux/vm.cfg': 'cfg' }, fillDelay: 1e9 });
  const first = await dispatchFetch(sw, '/linux/vm.cfg?v=L1');
  assert.equal(await first.response.text(), 'cfg');
  assert.deepEqual(sw.log.fetches, [{ path: '/linux/vm.cfg?v=L1', cache: 'no-cache' }]);
  const cache = await sw.caches.open('codeladder-linux-L1');
  assert.ok(await cache.match(`${ORIGIN}/linux/vm.cfg`));
  // Untagged requests (an older worker script, or the emulator's JS) too.
  const second = await dispatchFetch(sw, '/linux/vm.cfg');
  assert.equal(await second.response.text(), 'cfg');
  assert.equal(sw.log.fetches.length, 1);
});

test('with the storage full, files still come from the network', async () => {
  const fail = async () => { throw new Error('QuotaExceededError'); };
  const broken = {
    'put fails': (cache) => { cache.put = fail; },
    // Firefox reports nothing and keeps an empty file.
    'put keeps an empty file': (cache) => { cache.put = (req) => FakeCache.prototype.put.call(cache, req, new Response('')); },
    // Chrome, with not a byte left.
    'match fails': (cache) => { cache.match = cache.put = fail; },
  };
  for (const [how, breakIt] of Object.entries(broken)) {
    const sw = loadSW({ files: { '/linux/vm.cfg': 'cfg', '/exercises/index.json': '{}' }, fillDelay: 1e9 });
    for (const name of ['codeladder-linux-L1', 'codeladder-app-b1']) breakIt(await sw.caches.open(name));
    for (const [path, body] of [['/linux/vm.cfg?v=L1', 'cfg'], ['/exercises/index.json', '{}']]) {
      for (const visit of ['first visit', 'second visit']) {
        const { response, waits } = await dispatchFetch(sw, path);
        await Promise.all(waits.slice(1)); // not the Linux fill, which waits
        assert.equal(await response.text(), body, `${how}, ${visit}: ${path}`);
      }
    }
  }
});

test('once Linux is in use, the boot files and the listed files of the root filesystem are cached', async () => {
  const files = {
    '/linux/rootfs/head': 'Version: 1\nNextFileID: 12\nFSFileCount: 17\n',
    '/linux/vm.cfg': 'cfg',
    '/linux/tinyemu.js': 'js',
    '/linux/tinyemu.wasm': 'wasm',
    '/linux/bbl64.bin': 'bbl',
    '/linux/kernel-riscv64.bin': 'kernel',
    '/linux/rootfs/files/0000000000000001': 'root dir',
    '/linux/rootfs/files/0000000000000002': 'two',
    '/linux/rootfs/files/0000000000000010': 'sixteen',
  };
  const more = { '/linux/rootfs/files/0000000000000003': 'not listed', '/linux/rootfs/files/0000000000000011': 'not listed' };
  const sw = loadSW({ files: { ...files, ...more }, linuxFiles: [[1, 2], [16, 16]] });
  const { waits } = await dispatchFetch(sw, '/linux/rootfs/files/0000000000000002?v=L1');
  assert.equal(waits.length, 1);
  await Promise.all(waits);
  const cache = await sw.caches.open('codeladder-linux-L1');
  for (const path of Object.keys(files)) assert.ok(await cache.match(`${ORIGIN}${path}`), path);
  assert.equal(cache.entries.size, Object.keys(files).length);
  // Each file was downloaded once.
  assert.deepEqual(sw.log.fetches.map((f) => f.path.split('?')[0]).sort(), Object.keys(files).sort());
  assert.ok(sw.log.fetches.every((f) => f.cache === 'no-cache'));
  // Not again in the same worker.
  const again = await dispatchFetch(sw, '/linux/vm.cfg?v=L1');
  assert.equal(again.waits.length, 0);
  // A file that is not listed is cached once Linux reads it.
  const page = await dispatchFetch(sw, '/linux/rootfs/files/0000000000000011?v=L1');
  assert.equal(await page.response.text(), 'not listed');
  assert.ok(await cache.match(`${ORIGIN}/linux/rootfs/files/0000000000000011`));
});

test('the background fill stops if the site now serves another Linux', async () => {
  const site = { linux: 'L1' };
  const files = Object.fromEntries([1, 2, 3, 4, 5, 6].map((id) => [guest(id), `file ${id}`]));
  files['/linux/rootfs/head'] = () => {
    site.linux = 'L2'; // from here on
    return new Response('head', { headers: { 'X-CodeLadder-Linux': 'L1' } });
  };
  const sw = loadSW({ files, site, linuxFiles: [[1, 6]] });
  await Promise.all((await dispatchFetch(sw, `${guest(6)}?v=L1`)).waits);
  const cache = await sw.caches.open('codeladder-linux-L1');
  assert.deepEqual([...cache.entries.keys()], [`${ORIGIN}${guest(6)}`, `${ORIGIN}/linux/rootfs/head`]);
  assert.ok(sw.log.fetches.length < 10, 'it asks for no more files');
});

test('install caches the shell and every exercise file, then takes over', async () => {
  const index = {
    units: [
      {
        exercises: [
          { slug: 'a', files: { solution: 'a.c', header: 'a.h', test: 'test_a.c' }, extra_files: ['in.txt'], demos: ['d.c'] },
          { slug: 'b', files: { solution: 'b.c', header: 'b.h', test: 'test_b.c' }, extra_files: [] },
        ],
      },
    ],
  };
  const files = { '/': '<html>', '/app.js': 'js', '/exercises/index.json': JSON.stringify(index) };
  for (const ex of index.units[0].exercises) {
    for (const f of ['README.html', 'Makefile', ...Object.values(ex.files), ...ex.extra_files, ...(ex.demos ?? []).map((d) => `demo/${d}`)]) {
      files[`/exercises/${ex.slug}/${f}`] = `${ex.slug}/${f}`;
    }
  }
  const sw = loadSW({ files });
  await dispatch(sw, 'install');
  const cache = await sw.caches.open('codeladder-app-b1');
  for (const path of Object.keys(files)) assert.ok(await cache.match(`${ORIGIN}${path}`), path);
  assert.equal(sw.log.skipWaiting, 1);
  // Served offline from the cache afterwards.
  const res = await dispatchFetch(sw, '/exercises/a/in.txt');
  assert.equal(await res.response.text(), 'a/in.txt');
  assert.equal(await (await dispatchFetch(sw, '/exercises/a/demo/d.c')).response.text(), 'a/demo/d.c');
});

test('install caches the fonts the build lists, so text keeps its face offline', async () => {
  const fonts = ['/fonts/text-AB12.woff2', '/fonts/mono-CD34.woff2'];
  const files = { '/': '<html>', '/styles.css': 'css' };
  for (const f of fonts) files[f] = `font ${f}`;
  const sw = loadSW({ files, fonts });
  await dispatch(sw, 'install');
  const cache = await sw.caches.open('codeladder-app-b1');
  for (const f of fonts) assert.ok(await cache.match(`${ORIGIN}${f}`), f);
  for (const f of fonts) delete files[f]; // the network has them no more
  const res = await dispatchFetch(sw, fonts[0]);
  assert.equal(await res.response.text(), `font ${fonts[0]}`);
});

test('install still succeeds when the network fails', async () => {
  const sw = loadSW({});
  await dispatch(sw, 'install');
  assert.equal(sw.log.skipWaiting, 1);
});

test('activate deletes other CodeLadder caches and claims the pages', async () => {
  const sw = loadSW({
    cacheNames: ['codeladder-app-b0', 'codeladder-linux-L0', 'codeladder-app-b1', 'codeladder-linux-L1', 'other'],
  });
  await dispatch(sw, 'activate');
  assert.deepEqual((await sw.caches.keys()).sort(), ['codeladder-app-b1', 'codeladder-linux-L1', 'other']);
  assert.equal(sw.log.claims, 1);
});

test('activate does not wait for the pages to answer the claim', async () => {
  // Firefox asks every worker of a page, and an idle thread of the C
  // assistant never answers. It holds the page's requests until this event
  // is over, or for a minute.
  const sw = loadSW({ cacheNames: ['codeladder-app-b0'], claim: () => new Promise(() => {}) });
  const over = await Promise.race([
    dispatch(sw, 'activate').then(() => true),
    new Promise((resolve) => setTimeout(resolve, 200, false)),
  ]);
  assert.equal(over, true);
  assert.equal(sw.log.claims, 1);
  assert.deepEqual(await sw.caches.keys(), []);
});

test('downloads and other paths are left to the network', async () => {
  const sw = loadSW({});
  assert.equal((await dispatchFetch(sw, '/dl/a.tar.gz')).response, null);
  assert.equal((await dispatchFetch(sw, '/app.js.map')).response, null);
  assert.equal((await dispatchFetch(sw, '/linux/vm.cfg', { method: 'POST' })).response, null);
});
