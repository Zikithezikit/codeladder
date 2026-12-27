// src/vm/worker.js in a Node worker thread, with a stand-in for the
// emscripten module (vendor/linux/tinyemu.js) that records what the worker
// asks of it. tools/vm_smoke.mjs runs the worker against the real emulator.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';

const WORKER = new URL('../src/vm/worker.js', import.meta.url).href;

// The stand-in module: reports the options it was given and the arguments
// of vm_start, then has TinyEMU download a guest file through the
// worker's hooks, trying up to four times (status 0: it did not come).
const FAKE_EMULATOR = `
export default async function createTinyEMU(opts) {
  const report = (what) => opts.print(JSON.stringify(what));
  const M = {
    stringToNewUTF8: (s) => s,
    _free() {},
    _vm_run_slice: () => 50,
    _vm_start(cfg, memoryMB, cmdline) {
      const file = opts.resolveURL(new URL('rootfs/files/0000000000000034', cfg).href);
      report({ cfg, memoryMB, cmdline, file, wasm: opts.locateFile('tinyemu.wasm') });
      const ask = (tries) => opts.fetch(file).then(async (r) => {
        if (r.ok) opts.onDownload((await r.arrayBuffer()).byteLength, file);
        report({ fetched: r.status });
      }, () => {
        report('failed try ' + tries);
        return tries < 4 ? ask(tries + 1) : report({ fetched: 0 });
      });
      ask(1).then(() => ask(1)).then(() => report('opened twice'));
    },
  };
  return M;
}`;
const MODULE_URL = `data:text/javascript,${encodeURIComponent(FAKE_EMULATOR)}`;

// Runs worker.js as a Web Worker would, with __LINUX_VERSION__ defined as
// tools/build.mjs does (or not at all) and a fetch() that answers like the
// service worker (src/sw.js) for a request of another Linux build, or like
// the site (public/_headers), which names its Linux, or fails as a lost
// connection does, before the answer or halfway through the file.
const BOOTSTRAP = `
const { parentPort, workerData } = require('node:worker_threads');
globalThis.self = globalThis;
if (workerData.version !== null) globalThis.__LINUX_VERSION__ = workerData.version;
globalThis.fetch = async (url) => {
  if (String(url).endsWith('tinyemu.wasm')) return new Response('not wasm', { status: 404 });
  if (workerData.stale) {
    return new Response('gone', { status: 409, headers: { 'X-CodeLadder-Stale-Linux': '1' } });
  }
  if (workerData.site) return new Response('file', { headers: { 'X-CodeLadder-Linux': workerData.site } });
  if (workerData.lost === 'for good') return new Response('no such file', { status: 404 });
  if (workerData.lost === 'at once') throw new TypeError('Failed to fetch');
  if (workerData.lost === 'halfway') {
    return new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array(2)); },
      pull(c) { c.error(new TypeError('network error')); },
    }));
  }
  return new Response('file');
};
self.postMessage = (msg) => parentPort.postMessage(msg);
parentPort.on('message', (data) => self.onmessage({ data }));
import(workerData.url).then(() => parentPort.postMessage({ type: 'loaded' }));
`;

/** Start the worker; resolves with the messages it sent once `until` matches one. */
function runWorker({ version = null, stale = false, site = null, lost = null }, until) {
  const thread = new Worker(BOOTSTRAP, { eval: true, workerData: { url: WORKER, version, stale, site, lost } });
  const messages = [];
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out: ${JSON.stringify(messages)}`)), 5000);
    thread.on('error', reject);
    thread.on('message', (msg) => {
      if (msg.type === 'loaded') {
        thread.postMessage({ type: 'start', base: 'http://site.test/linux/', moduleUrl: MODULE_URL, memoryMB: 64 });
        return;
      }
      messages.push(msg);
      if (until(msg)) {
        clearTimeout(timer);
        thread.terminate();
        resolve(messages);
      }
    });
  });
}

const reports = (messages) =>
  messages.filter((m) => m.type === 'log' && m.text.startsWith('{')).map((m) => JSON.parse(m.text));

test('the kernel command line gets noirqdebug and the time; files are untagged without a Linux version', async () => {
  const before = Math.floor(Date.now() / 1000);
  const messages = await runWorker({}, (m) => m.type === 'log' && m.text.includes('fetched'));
  const after = Math.floor(Date.now() / 1000);
  const [start, fetched] = reports(messages);
  // The guest sets its clock from codeladder.epoch (image/guest/rc).
  const m = /^noirqdebug codeladder\.epoch=(\d+)$/.exec(start.cmdline);
  assert.ok(m, start.cmdline);
  assert.ok(Number(m[1]) >= before && Number(m[1]) <= after, start.cmdline);
  assert.equal(start.memoryMB, 64);
  assert.equal(start.cfg, 'http://site.test/linux/vm.cfg');
  assert.equal(start.file, 'http://site.test/linux/rootfs/files/0000000000000034');
  assert.equal(start.wasm, 'http://site.test/linux/tinyemu.wasm');
  assert.equal(fetched.fetched, 200);
  assert.ok(!messages.some((m) => m.type === 'fatal'));
});

test('a bundled worker tags every guest file with its Linux version', async () => {
  const messages = await runWorker({ version: 'abc123' }, (m) => m.type === 'log' && m.text.includes('fetched'));
  const [start] = reports(messages);
  // vm.cfg itself goes through resolveURL when TinyEMU fetches it.
  assert.equal(start.cfg, 'http://site.test/linux/vm.cfg');
  assert.equal(start.file, 'http://site.test/linux/rootfs/files/0000000000000034?v=abc123');
  assert.equal(start.wasm, 'http://site.test/linux/tinyemu.wasm?v=abc123');
});

test('a "different Linux build" answer stops the emulator with stale: true', async () => {
  const messages = await runWorker({ version: 'abc123', stale: true }, (m) => m.type === 'fatal');
  const fatal = messages.at(-1);
  assert.equal(fatal.stale, true);
  assert.match(fatal.message, /site was updated/);
});

test('so does a file that the site itself serves from another Linux, where there is no service worker', async () => {
  const messages = await runWorker({ version: 'abc123', site: 'def456' }, (m) => m.type === 'fatal');
  assert.equal(messages.at(-1).stale, true);
  for (const [version, site] of [['abc123', 'abc123'], [null, 'abc123'], ['abc123', null]]) {
    const same = await runWorker({ version, site }, (m) => m.type === 'log' && m.text.includes('fetched'));
    assert.equal(reports(same).at(-1).fetched, 200);
    assert.ok(!same.some((m) => m.type === 'fatal'), `the worker's Linux: ${version}, the site's: ${site}`);
  }
});

test('the page hears of each guest file that came and of each that TinyEMU gave up on', async () => {
  const FILE = 'http://site.test/linux/rootfs/files/0000000000000034';
  const heard = async (lost, end = 'fetched') => (await runWorker({ lost }, (m) => m.type === 'log' && m.text.includes(end)))
    .filter((m) => m.type === 'unread' || m.type === 'progress' || /failed try/.test(m.text))
    .map((m) => (m.type === 'log' ? JSON.parse(m.text) : m));
  assert.deepEqual(await heard(null), [{ type: 'progress', loadedBytes: 4, url: FILE }]);
  const gaveUp = { type: 'unread', url: FILE };
  assert.deepEqual(await heard('for good'), [gaveUp]);
  const fourTries = ['failed try 1', 'failed try 2', 'failed try 3', gaveUp, 'failed try 4'];
  assert.deepEqual(await heard('at once'), fourTries);
  assert.deepEqual(await heard('halfway'), fourTries);
  assert.deepEqual(await heard('at once', 'opened twice'), [...fourTries, ...fourTries], 'each open has four tries');
});

test('other fatal errors are not stale', async () => {
  // The stand-in's wasm download fails; drop the module override so the
  // worker fetches tinyemu.wasm itself.
  const thread = new Worker(BOOTSTRAP, { eval: true, workerData: { url: WORKER, version: null, stale: false } });
  const fatal = await new Promise((resolve, reject) => {
    thread.on('error', reject);
    thread.on('message', (msg) => {
      if (msg.type === 'loaded') {
        const mod = `data:text/javascript,${encodeURIComponent(
          'export default (opts) => new Promise(() => opts.instantiateWasm({}, () => {}));')}`;
        thread.postMessage({ type: 'start', base: 'http://site.test/linux/', moduleUrl: mod });
      } else if (msg.type === 'fatal') {
        resolve(msg);
      }
    });
  });
  thread.terminate();
  assert.equal(fatal.stale, false);
  assert.match(fatal.message, /tinyemu.wasm: HTTP 404/);
});
