// The C language server: clangd compiled to WebAssembly (image/clangd/),
// in a module Web Worker. The page (src/lsp/client.js) talks to it with
// messages:
//
//   page -> worker  {type: 'start', base, version}   load and start clangd
//                   {type: 'files', files: {path: text}}  write files clangd may read
//                   {type: 'lsp', message}           one JSON-RPC message (a string)
//   worker -> page  {type: 'progress', loaded, total}  bytes of clangd downloaded
//                   {type: 'ready'}                  clangd is running
//                   {type: 'lsp', message}           one JSON-RPC message
//                   {type: 'failed', message}        clangd could not start or stopped
//
// clangd's stdin is a queue of chunks this worker fills; the patched clangd
// awaits Module.stdinReady() before each read. Its stdout goes through a
// Content-Length parser. clangd sees an in-memory file system: the guest's
// musl headers and clang's own headers (dist/clangd/headers.json.gz) and
// the exercise files under /work/<slug>/, with /work/compile_flags.txt
// describing how the guest compiles them.
import { frameMessage, MessageReader } from './framing.js';

const WORKSPACE = '/work';
const RESOURCE_DIR = '/clang-resource';

// How the website's guest compiles (64-bit RISC-V, musl), so clangd's
// warnings and completions match it. The local Makefile adds -D_GNU_SOURCE;
// the guest does not.
export const COMPILE_FLAGS = [
  '--target=riscv64-alpine-linux-musl',
  '-std=gnu11',
  '-Wall',
  '-Wextra',
  '-pthread',
  `-resource-dir=${RESOURCE_DIR}`,
];

const CLANGD_ARGS = [
  '--background-index=false',
  '--clang-tidy=false',
  '--pch-storage=memory',
  '--header-insertion=iwyu',
  '--header-insertion-decorators=false',
  '--completion-style=detailed',
  '--function-arg-placeholders=true',
  '--limit-results=60',
  '-j=2',
  '--log=error',
];

const stdinQueue = [];
let stdinChunk = null;
let stdinPos = 0;
let wakeReader = null;
let clangd = null;
let started = false;
const pendingFiles = [];
const pendingMessages = [];

function post(message) {
  self.postMessage(message);
}

function enqueue(json) {
  for (const chunk of frameMessage(json)) stdinQueue.push(chunk);
  if (wakeReader) {
    const wake = wakeReader;
    wakeReader = null;
    wake();
  }
}

// One byte per call; null ends the current read, so every read returns
// exactly one queued chunk (see image/clangd/0001-wait-for-stdin.patch).
function stdin() {
  if (!stdinChunk) {
    stdinChunk = stdinQueue.shift() ?? null;
    stdinPos = 0;
    if (!stdinChunk) return null;
  }
  if (stdinPos < stdinChunk.length) return stdinChunk[stdinPos++];
  stdinChunk = null;
  return null;
}

function stdinReady() {
  if (stdinQueue.length > 0) return Promise.resolve();
  return new Promise((resolve) => {
    wakeReader = resolve;
  });
}

const reader = new MessageReader((message) => {
  if (message) post({ type: 'lsp', message });
});

let stderrLine = '';
function stderr(byte) {
  if (byte === 10) {
    if (stderrLine.trim()) console.debug('[clangd]', stderrLine);
    stderrLine = '';
  } else if (stderrLine.length < 2000) {
    stderrLine += String.fromCharCode(byte);
  }
}

async function fetchBytes(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  let loaded = 0;
  const counted = new TransformStream({
    transform(chunk, controller) {
      loaded += chunk.byteLength;
      onProgress?.(loaded, total);
      controller.enqueue(chunk);
    },
  });
  const body = res.body.pipeThrough(counted);
  const stream = url.split('?')[0].endsWith('.gz') ? body.pipeThrough(new DecompressionStream('gzip')) : body;
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function mkdirs(FS, dir) {
  let path = '';
  for (const part of dir.split('/').filter(Boolean)) {
    path += `/${part}`;
    try {
      FS.mkdir(path);
    } catch {
      // exists
    }
  }
}

function writeFiles(files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirs(clangd.FS, path.slice(0, path.lastIndexOf('/')));
    clangd.FS.writeFile(path, text);
  }
}

async function start({ base, version }) {
  if (started) return;
  started = true;
  const q = version ? `?v=${encodeURIComponent(version)}` : '';
  const [{ default: createClangd }, wasmBinary, headers] = await Promise.all([
    import(/* @vite-ignore */ `${base}clangd.js${q}`),
    fetchBytes(`${base}clangd.wasm.gz${q}`, (loaded, total) => post({ type: 'progress', loaded, total })),
    fetchBytes(`${base}headers.json.gz${q}`).then((bytes) => JSON.parse(new TextDecoder().decode(bytes))),
  ]).catch((err) => {
    console.warn('clangd did not download', err);
    throw new Error("it didn't download. Check your connection, then reload the page");
  });
  clangd = await createClangd({
    thisProgram: '/usr/bin/clangd',
    wasmBinary: wasmBinary.buffer,
    mainScriptUrlOrBlob: `${base}clangd.js${q}`,
    stdin,
    stdout: (byte) => reader.pushByte(byte),
    stderr,
    stdinReady,
    print: (line) => console.debug('[clangd]', line),
    printErr: (line) => console.debug('[clangd]', line),
    onExit: (code) => post({ type: 'failed', message: `clangd exited (${code})` }),
    onAbort: (what) => post({ type: 'failed', message: `clangd stopped: ${what}` }),
  });
  const files = {};
  for (const [rel, text] of Object.entries(headers.usr ?? {})) files[`/usr/include/${rel}`] = text;
  for (const [rel, text] of Object.entries(headers.resource ?? {})) files[`${RESOURCE_DIR}/include/${rel}`] = text;
  files[`${WORKSPACE}/compile_flags.txt`] = `${COMPILE_FLAGS.join('\n')}\n`;
  // The starting code includes the headers a solution will need: don't mark them as unused.
  files[`${WORKSPACE}/.clangd`] = 'Diagnostics:\n  UnusedIncludes: None\n';
  writeFiles(files);
  for (const f of pendingFiles.splice(0)) writeFiles(f);
  for (const m of pendingMessages.splice(0)) enqueue(m);
  // callMain runs until clangd first waits for input, then returns; clangd
  // carries on whenever input arrives.
  clangd.callMain(CLANGD_ARGS);
  post({ type: 'ready' });
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (msg?.type === 'start') {
    start(msg).catch((err) => post({ type: 'failed', message: err?.message ?? String(err) }));
  } else if (msg?.type === 'files') {
    if (clangd) writeFiles(msg.files);
    else pendingFiles.push(msg.files);
  } else if (msg?.type === 'lsp') {
    if (clangd) enqueue(msg.message);
    else pendingMessages.push(msg.message);
  }
});
