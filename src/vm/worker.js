// The Linux VM worker: runs TinyEMU (vendor/linux/tinyemu.js + .wasm) off
// the main thread. Bundled by tools/build.mjs to dist/vm-worker.js and
// started by src/vm/client.js as a module worker. No DOM is used here.
//
// Messages from the page:
//   {type: 'start', base, moduleUrl?, memoryMB?}  load the emulator and boot
//   {type: 'input', data: string|Uint8Array}      console input
//   {type: 'import', name, data: Uint8Array}      put a file in the guest's /tmp
// Messages to the page:
//   {type: 'progress', loadedBytes, url?}  bytes downloaded so far; url: the
//                                    guest's file that came
//   {type: 'unread', url}            TinyEMU gave up on one
//   {type: 'phase', phase}           'loading' (emulator, kernel, file list)
//                                    then 'booting' (the kernel runs)
//   {type: 'downloading', active}    the guest waits on file downloads
//   {type: 'output', data: Uint8Array}  console output (raw bytes)
//   {type: 'log', text}              emulator diagnostics
//   {type: 'fatal', message, stale?}  the emulator stopped; stale: true
//                                    means the site was updated under it
//                                    (see LINUX_VERSION below)

const SLICE_MS = 20;         // run the CPU this long before yielding
const INPUT_PER_TICK = 4096; // console bytes handed to the emulator per tick

// Appended to the kernel command line of vm.cfg (TinyEMU's vm_start adds
// it). TinyEMU's virtio console raises its interrupt for every write, and
// Linux finds most of them already handled. A job that prints a few
// thousand lines a second (an endless printf loop, `yes`, a big `seq`)
// made the kernel's spurious-interrupt detector turn the console IRQ off
// ("Disabling IRQ #1"): the guest went silent and the watchdog rebooted it,
// so the student saw a crash instead of the time limit. noirqdebug turns
// that detector off. Each boot also passes the time, codeladder.epoch=
// <seconds since 1970>: the machine has no clock of its own, and
// /etc/codeladder/rc sets the guest's from it.
const KERNEL_ARGS = 'noirqdebug';
const kernelArgs = () => `${KERNEL_ARGS} codeladder.epoch=${Math.floor(Date.now() / 1000)}`;

// The hash of vendor/linux this worker was built with (tools/build.mjs
// defines __LINUX_VERSION__; unbundled, as under Node, there is none).
// Every guest file is requested with ?v=<version>, so the service worker
// (src/sw.js) can refuse to serve files of a different Linux build to a
// machine that is already running: the root filesystem's file names are
// sequential ids, so mixing two builds gives wrong files. It answers 409
// with the first header below, and the page then restarts the machine with
// the current worker (src/vm/client.js). Without a service worker the files
// come from the site itself, which names their Linux in the second header
// (public/_headers).
const LINUX_VERSION =
  typeof __LINUX_VERSION__ === 'string' && __LINUX_VERSION__ !== 'none' ? __LINUX_VERSION__ : '';
const STALE_HEADER = 'X-CodeLadder-Stale-Linux';
const VERSION_HEADER = 'X-CodeLadder-Linux';

let M = null;                // the emscripten module
let running = false;
let booting = false;
let loadedBytes = 0;
let timer = null;
let immediate = false;
let dead = false;
let staleSeen = false;       // a file came from another Linux build, or was refused as such
const pendingInput = [];     // bytes not yet accepted by the console FIFO
let pendingInputPos = 0;
const outChunks = [];
const encoder = new TextEncoder();

const post = (msg, transfer) => self.postMessage(msg, transfer ?? []);

// Zero-delay scheduling without the 4 ms clamp of nested setTimeout.
const channel = new MessageChannel();
channel.port1.onmessage = () => {
  immediate = false;
  tick();
};

function schedule(ms) {
  if (dead) return;
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (ms <= 0) {
    if (!immediate) {
      immediate = true;
      channel.port2.postMessage(0);
    }
  } else {
    timer = setTimeout(() => {
      timer = null;
      tick();
    }, ms);
  }
}

function fatal(err) {
  if (dead) return;
  dead = true;
  running = false;
  if (timer !== null) clearTimeout(timer);
  flushOutput();
  const message = err?.message ?? String(err);
  post({ type: 'fatal', message, stale: staleSeen });
}

function flushOutput() {
  if (outChunks.length === 0) return;
  let data;
  if (outChunks.length === 1) {
    data = outChunks[0];
  } else {
    const n = outChunks.reduce((a, c) => a + c.length, 0);
    data = new Uint8Array(n);
    let off = 0;
    for (const c of outChunks) {
      data.set(c, off);
      off += c.length;
    }
  }
  outChunks.length = 0;
  post({ type: 'output', data }, [data.buffer]);
}

function feedInput() {
  let budget = INPUT_PER_TICK;
  while (pendingInput.length && budget > 0) {
    const chunk = pendingInput[0];
    while (pendingInputPos < chunk.length && budget > 0) {
      if (!M._console_queue_char(chunk[pendingInputPos])) return; // FIFO full
      pendingInputPos++;
      budget--;
    }
    if (pendingInputPos >= chunk.length) {
      pendingInput.shift();
      pendingInputPos = 0;
    }
  }
}

function tick() {
  if (!running || dead) return;
  let delay;
  try {
    feedInput();
    delay = M._vm_run_slice(SLICE_MS);
  } catch (e) {
    fatal(e);
    return;
  }
  flushOutput();
  if (delay < 0) {
    schedule(10); // still loading the configuration, kernel or file list
    return;
  }
  if (booting) {
    booting = false;
    post({ type: 'phase', phase: 'booting' });
  }
  if (pendingInput.length && delay > 1) delay = 1;
  schedule(delay);
}

function isStale(resp) {
  if (resp.status === 409 && resp.headers.get(STALE_HEADER) === '1') return true;
  return LINUX_VERSION !== '' && (resp.headers.get(VERSION_HEADER) ?? LINUX_VERSION) !== LINUX_VERSION;
}

function staleFatal() {
  if (dead) return;
  staleSeen = true;
  fatal(new Error('the site was updated while Linux was running'));
}

// TinyEMU tries a file four times when the network or the server fails, and
// once when the server says there is none (4xx).
const TRIES = 4;
const failedTries = new Map(); // url -> count

// fetch() for everything TinyEMU downloads: notices the service worker's
// "different Linux build" answer, and tells the page of a file that does not
// come (the guest only sees an I/O error). It reads the whole file, so that
// TinyEMU tries one that breaks off again, like one that never came.
async function guestFetch(url, init) {
  let resp = null;
  let file = null;
  try {
    resp = await fetch(url, init);
    if (isStale(resp)) staleFatal();
    if (!resp.ok) return resp;
    file = new Response(await resp.arrayBuffer());
    return file;
  } finally {
    const tries = file ? 0 : (failedTries.get(url) ?? 0) + 1;
    const gaveUp = tries === TRIES || (resp?.status >= 400 && resp.status < 500);
    failedTries.set(url, gaveUp ? 0 : tries); // the guest's next open starts over
    if (gaveUp) post({ type: 'unread', url });
  }
}

async function start({ base, moduleUrl, memoryMB = 192 }) {
  const abs = (u) => new URL(u, base).href;
  // Guest files carry the Linux version (see LINUX_VERSION).
  const tagged = (u) => {
    const url = new URL(u, base);
    if (LINUX_VERSION && url.href.startsWith(base)) url.searchParams.set('v', LINUX_VERSION);
    return url.href;
  };
  post({ type: 'phase', phase: 'loading' });
  const { default: createTinyEMU } = await import(moduleUrl ?? abs('tinyemu.js'));
  const addBytes = (n, url) => {
    loadedBytes += n;
    post({ type: 'progress', loadedBytes, url });
  };
  M = await createTinyEMU({
    locateFile: (path) => tagged(path),
    instantiateWasm(imports, done) {
      (async () => {
        const resp = await guestFetch(tagged('tinyemu.wasm'));
        if (!resp.ok) throw new Error(`tinyemu.wasm: HTTP ${resp.status}`);
        const bytes = await resp.arrayBuffer();
        addBytes(bytes.byteLength);
        const { instance, module } = await WebAssembly.instantiate(bytes, imports);
        done(instance, module);
      })().catch(fatal);
      return {};
    },
    resolveURL: tagged,
    fetch: guestFetch,
    onConsoleWrite: (bytes) => outChunks.push(bytes),
    onDownload: addBytes,
    onDownloading: (active) => post({ type: 'downloading', active }),
    onFatal: fatal,
    onAbort: (what) => fatal(new Error(`abort: ${what}`)),
    print: (text) => post({ type: 'log', text }),
    printErr: (text) => post({ type: 'log', text }),
  });
  // vm.cfg is fetched through resolveURL, which adds the version.
  const cfg = M.stringToNewUTF8(abs('vm.cfg'));
  const cmdline = M.stringToNewUTF8(kernelArgs());
  // vm_start(url, ram_size_mb, cmdline, password, width, height, has_network)
  M._vm_start(cfg, memoryMB, cmdline, 0, 0, 0, 0);
  M._free(cfg);
  M._free(cmdline);
  running = true;
  booting = true;
  schedule(0);
}

function importFile(name, data) {
  // fs_import_file takes ownership of the buffer (it frees it).
  const buf = M._malloc(data.length || 1);
  M.HEAPU8.set(data, buf);
  const namePtr = M.stringToNewUTF8(name);
  M._fs_import_file(namePtr, buf, data.length);
  M._free(namePtr);
}

self.onmessage = (e) => {
  const msg = e.data;
  try {
    switch (msg.type) {
      case 'start':
        if (!M && !dead) start(msg).catch(fatal);
        break;
      case 'input': {
        const bytes = typeof msg.data === 'string' ? encoder.encode(msg.data) : msg.data;
        if (bytes.length) pendingInput.push(bytes);
        if (running) schedule(0);
        break;
      }
      case 'import':
        if (!M) throw new Error('import before the emulator started');
        importFile(msg.name, msg.data);
        break;
    }
  } catch (err) {
    fatal(err);
  }
};
