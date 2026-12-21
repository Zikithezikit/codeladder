#!/usr/bin/env node
// Acceptance test for the in-browser Linux VM, run headless in Node.
//
//   node tools/vm_smoke.mjs [--dir vendor/linux] [--slug copy-file] [--quick]
//                           [--all] [--trace] [--latency MS] [--verbose]
//                           [--worker dist/vm-worker.js]
//
// Serves the VM directory (tinyemu.js, tinyemu.wasm, vm.cfg, bbl64.bin,
// kernel-riscv64.bin, rootfs/) from a local HTTP server, runs the real
// src/vm/worker.js in a worker thread (with a small shim that makes it look
// like a Web Worker) driven by the real src/vm/client.js, boots Linux, and
// runs the exercise's reference solution exactly as the site does
// (job tar + run.sh). It then checks a second, warm run, the time limit
// (status 137), a job that floods the console, and that the page recovers
// a guest that jobs broke (processes left behind holding every process
// slot, a full /tmp). Prints boot and job times.
//
//   --all      also run every other exercise's reference solution
//   --trace    list the guest files fetched during boot and each job
//              (input for image/preload.txt)
//   --latency MS  delay every HTTP response (simulates a real network)
//   --verbose  copy the guest console to stdout
//   --worker FILE  run this worker script instead of src/vm/worker.js (for
//              example the bundled dist/vm-worker.js, which tags its
//              requests with the Linux version)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve, extname, normalize, sep } from 'node:path';
import { LinuxVM } from '../src/vm/client.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const dir = resolve(opt('--dir', join(ROOT, 'vendor', 'linux')));
const slug = opt('--slug', 'copy-file');
const quick = args.includes('--quick');
const all = args.includes('--all');
const trace = args.includes('--trace');
const latency = Number(opt('--latency', 0));
const workerFile = resolve(opt('--worker', join(ROOT, 'src', 'vm', 'worker.js')));
const US = '\x1f';

// Keep in sync with tools/check_exercises.py RUN_SH and src/runner.
const RUN_SH = ({ test, solution, perTest }) => `mkdir -p tmp
echo "@@COMPILE"
if tcc -Wall -o test ${test} ${solution} -lpthread 2>&1; then
  echo "@@COMPILED 0"
else
  echo "@@COMPILED 1"
  exit 0
fi
TMPDIR=$PWD/tmp LADDER_FORMAT=machine LADDER_TIMEOUT=${perTest} ./test
`;

const MIME = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.cfg': 'text/plain',
  '.json': 'application/json',
};

function serve(rootDir) {
  const stats = { requests: 0, bytes: 0, log: [] };
  const server = createServer(async (req, res) => {
    stats.requests++;
    stats.log.push(req.url);
    try {
      const url = new URL(req.url, 'http://x');
      if (!url.pathname.startsWith('/linux/')) throw new Error('not found');
      const rel = decodeURIComponent(url.pathname.slice('/linux/'.length));
      const file = normalize(join(rootDir, rel));
      if (file !== rootDir && !file.startsWith(rootDir + sep)) throw new Error('not found');
      const st = await stat(file);
      if (!st.isFile()) throw new Error('not found');
      const body = await readFile(file);
      stats.bytes += body.length;
      if (latency) await new Promise((ok) => setTimeout(ok, latency));
      res.writeHead(200, {
        'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
        'Content-Length': body.length,
      });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, stats })));
}

// A Web-Worker-like object around a Node worker thread running worker.js.
const BOOTSTRAP = `
const { parentPort, workerData } = require('node:worker_threads');
globalThis.self = globalThis;
const queue = [];
let ready = false;
self.postMessage = (msg, transfer) => parentPort.postMessage(msg, transfer);
parentPort.on('message', (data) => {
  if (ready && self.onmessage) self.onmessage({ data });
  else queue.push(data);
});
import(workerData.url).then(() => {
  ready = true;
  for (const data of queue.splice(0)) self.onmessage({ data });
}, (e) => { throw e; });
`;

class NodeWebWorker {
  constructor(url) {
    this.onmessage = null;
    this.onerror = null;
    this.thread = new Worker(BOOTSTRAP, { eval: true, workerData: { url: String(url) } });
    this.thread.on('message', (data) => this.onmessage?.({ data }));
    this.thread.on('error', (e) => this.onerror?.({ message: e?.stack ?? String(e) }));
  }
  postMessage(msg, transfer) {
    this.thread.postMessage(msg, transfer);
  }
  terminate() {
    this.thread.terminate();
  }
}

// Map file ids of the 9p-over-HTTP tree to guest paths (from the file list).
function fileIds(rootDir) {
  const ids = new Map();
  const text = readFileSync(join(rootDir, 'rootfs', 'files', '0000000000000001'), 'utf8');
  const stack = [''];
  for (const line of text.split('\n').slice(3)) {
    if (line === '.') { stack.pop(); continue; }
    const m = /^(\d{6}) \d+ \d+ (?:(\d+) )?[\d.]+ (\S+)(?: (\S+))?$/.exec(line);
    if (!m) continue;
    const type = parseInt(m[1], 8) >> 12;
    const path = `${stack.at(-1)}/${m[3]}`;
    if (type === 4) stack.push(path);
    else if (type === 8 && m[4]) ids.set(m[4].padStart(16, '0'), path);
  }
  return ids;
}

function printTrace(title, urls, ids) {
  const paths = urls
    .map((u) => /\/rootfs\/files\/([0-9a-f]{16})(?:\?|$)/.exec(u)?.[1])
    .filter(Boolean)
    .map((id) => ids.get(id) ?? `?${id}`);
  console.log(`  ${title}: ${paths.length} guest files`);
  for (const p of paths) console.log(`    ${p}`);
}

function parseLadder(output) {
  const res = { started: 0, passed: 0, failed: [], warnings: [], done: null };
  for (const line of output.split('\n')) {
    const i = line.indexOf('@@LADDER' + US);
    if (i < 0) continue;
    const f = line.slice(i).split(US);
    if (f[1] === 'START') res.started++;
    else if (f[1] === 'PASS') res.passed++;
    else if (['FAIL', 'CRASH', 'TIMEOUT'].includes(f[1])) res.failed.push(f.slice(1).join(' | '));
    else if (f[1] === 'WARN') res.warnings.push(f.slice(2).join(' | '));
    else if (f[1] === 'DONE') res.done = [Number(f[2]), Number(f[3])];
  }
  return res;
}

function exerciseJob(name) {
  const ex = join(ROOT, 'exercises', name);
  const config = JSON.parse(readFileSync(join(ex, '.meta', 'config.json'), 'utf8'));
  const f = config.files;
  const timeout = config.timeout_seconds ?? 10;
  const files = {
    [f.test]: readFileSync(join(ex, f.test)),
    [f.header]: readFileSync(join(ex, f.header)),
    [f.solution]: readFileSync(join(ex, f.example)),
    'ladder.h': readFileSync(join(ROOT, 'harness', 'ladder.h')),
    'run.sh': RUN_SH({ test: f.test, solution: f.solution, perTest: Math.max(2, Math.floor(timeout / 2)) }),
  };
  for (const extra of config.extra_files ?? []) {
    files[extra.split('/').pop()] = readFileSync(join(ex, extra));
  }
  for (const k of Object.keys(files)) {
    if (Buffer.isBuffer(files[k])) files[k] = new Uint8Array(files[k]);
  }
  return { files, timeout };
}

const fmt = (ms) => `${(ms / 1000).toFixed(2)} s`;
const mib = (n) => `${(n / 1048576).toFixed(2)} MiB`;
let failures = 0;
function check(cond, what, detail = '') {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${what}`);
  if (!cond) {
    failures++;
    if (detail) console.log(detail);
  }
}

async function main() {
  for (const f of ['tinyemu.js', 'tinyemu.wasm', 'vm.cfg', 'bbl64.bin', 'kernel-riscv64.bin', 'rootfs/head']) {
    await stat(join(dir, f)).catch(() => {
      throw new Error(`${join(dir, f)} is missing (run image/build.sh)`);
    });
  }
  const { server, stats } = await serve(dir);
  const base = `http://127.0.0.1:${server.address().port}/linux/`;
  console.log(`serving ${dir} at ${base}`);

  const vm = new LinuxVM({
    base,
    workerUrl: pathToFileURL(workerFile),
    moduleUrl: pathToFileURL(join(dir, 'tinyemu.js')).href,
    createWorker: (url) => new NodeWebWorker(url),
  });
  const statuses = [];
  vm.onStatus = (s) => statuses.push(s);
  if (args.includes('--verbose')) vm.terminal((t) => process.stdout.write(t));

  try {
    const t0 = performance.now();
    await vm.boot();
    const bootMs = performance.now() - t0;
    console.log(`boot: ${fmt(bootMs)} (${stats.requests} requests, ${mib(stats.bytes)} downloaded)`);
    const ids = trace ? fileIds(dir) : null;
    if (trace) printTrace('boot', stats.log, ids);
    check(statuses.join(' ') === 'loading booting ready', `status sequence (${statuses.join(' -> ')})`);

    const { files, timeout } = exerciseJob(slug);
    const before = { ...stats };
    const out = await vm.runJob({ files, timeoutSeconds: timeout * 4 });
    console.log(`job ${slug} (cold): ${fmt(out.durationMs)} (${stats.requests - before.requests} requests, ` +
      `${mib(stats.bytes - before.bytes)} downloaded)`);
    if (trace) printTrace(`job ${slug}`, stats.log.slice(before.requests), ids);
    const res = parseLadder(out.output);
    check(out.status === 0 && !out.crashed && !out.timedOut, `job exit status ${out.status}`, out.output);
    check(out.output.includes('@@COMPILED 0'), 'compiled with tcc', out.output);
    check(res.done && res.failed.length === 0 && res.passed === res.started && res.passed > 0 &&
      res.done[0] === res.passed && res.done[1] === 0,
      `DONE ${res.done?.join(' passed ')} failed`, out.output);
    if (slug === 'copy-file') {
      check(res.done?.[0] === 12 && res.done?.[1] === 0, 'copy-file: 12 passed, 0 failed');
    }
    check(res.warnings.length === 0, 'no harness warnings', res.warnings.join('\n'));

    if (!quick) {
      const warm = await vm.runJob({ files, timeoutSeconds: timeout * 4 });
      const r2 = parseLadder(warm.output);
      console.log(`job ${slug} (warm): ${fmt(warm.durationMs)}`);
      check(warm.status === 0 && r2.done?.[1] === 0 && r2.done?.[0] === res.done?.[0], 'warm run passes too', warm.output);

      const hang = await vm.runJob({ files: { 'run.sh': 'echo started\nsleep 100\necho never\n' }, timeoutSeconds: 2 });
      console.log(`job time limit: ${fmt(hang.durationMs)}`);
      check(hang.timedOut && hang.status === 137 && hang.output.includes('started') &&
        !hang.output.includes('never'), `time limit kills the job (status ${hang.status})`, hang.output);

      const bad = await vm.runJob({ files: { 'run.sh': 'echo "@@COMPILE"\ntcc -o x nope.c 2>&1\necho rc=$?\nid -u\n' }, timeoutSeconds: 10 });
      check(bad.status === 0 && /rc=1/.test(bad.output) && /\n1000\n$/.test(bad.output),
        'errors are reported and jobs run as uid 1000', bad.output);
      check(await vm.ping(5000), 'agent answers PING');

      // Thousands of lines a second (an endless printf loop) used to make
      // the guest kernel turn the console interrupt off ("Disabling IRQ
      // #1"): the job then "crashed" 20 s after its limit. It shows on a
      // freshly booted machine, so reboot first.
      await vm.reboot();
      const loop = '#include <stdio.h>\nint main(void){for(int i=0;;i++)printf("%d\\n",i);}\n';
      const flood = await vm.runJob({
        files: { 'loop.c': loop, 'run.sh': 'tcc -o loop loop.c && ./loop\n' }, timeoutSeconds: 10,
      });
      console.log(`job flooding the console: ${fmt(flood.durationMs)}`);
      check(flood.status === 137 && !flood.crashed && flood.durationMs < 16000 && vm.status === 'ready' &&
        /\n\d{5,}\n$/.test(flood.output) && !flood.output.includes('Disabling IRQ'),
        `console flood ends at the time limit (status ${flood.status}, crashed ${flood.crashed})`,
        flood.output.slice(-500));

      // A fork loop outside any test, killed by the job's time limit, used
      // to outrun the agent's cleanup and leave every later job unable to fork.
      const forker = '#include <unistd.h>\nint main(void){for(;;)if(fork()<0)usleep(1000);}\n';
      const forks = await vm.runJob({
        files: { 'f.c': forker, 'run.sh': 'tcc -o f f.c && ./f\n' }, timeoutSeconds: 4,
      });
      const afterForks = await vm.runJob({ files: { 'run.sh': '/bin/true && echo ok\n' }, timeoutSeconds: 10 });
      check(forks.status === 137 && afterForks.status === 0 && afterForks.output === 'ok\n',
        `jobs run again after a fork loop (status ${forks.status}, then ${afterForks.status})`,
        afterForks.output.slice(-500));

      // A full /tmp (the guest imports jobs there) used to fail every later
      // job with status 254.
      const filler = '#include <stdio.h>\n#include <fcntl.h>\n#include <unistd.h>\n' +
        'static char b[1<<20];\nint main(void){char n[64];for(int i=0;i<300;i++){' +
        'snprintf(n,64,"/tmp/g%d",i);int fd=open(n,O_WRONLY|O_CREAT,0600);if(fd<0)return 1;' +
        'for(int k=0;k<7;k++)if(write(fd,b,sizeof b)<0)return 0;close(fd);}return 0;}\n';
      const fill = await vm.runJob({
        files: { 'w.c': filler, 'run.sh': 'tcc -o w w.c && ./w; df /tmp | tail -1\n' }, timeoutSeconds: 30,
      });
      const afterFill = await vm.runJob({ files: { 'run.sh': 'echo ok\n' }, timeoutSeconds: 10 });
      check(/ 100% /.test(fill.output) && afterFill.status === 0 && afterFill.output === 'ok\n',
        `jobs run again after /tmp filled up (status ${afterFill.status})`, `${fill.output}\n${afterFill.output}`.slice(-500));
    }
    if (all) {
      const slugs = readdirSync(join(ROOT, 'exercises'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name !== slug &&
          existsSync(join(ROOT, 'exercises', d.name, '.meta', 'config.json')))
        .map((d) => d.name).sort();
      for (const name of slugs) {
        const n0 = stats.requests;
        const job = exerciseJob(name);
        const r = await vm.runJob({ files: job.files, timeoutSeconds: job.timeout * 4 });
        const p = parseLadder(r.output);
        const good = r.status === 0 && p.done && p.failed.length === 0 && p.passed === p.started &&
          p.passed > 0 && p.warnings.length === 0;
        check(good, `${name}: ${p.passed}/${p.started} passed in ${fmt(r.durationMs)} (status ${r.status})`,
          r.output.slice(-3000));
        if (trace) printTrace(`job ${name}`, stats.log.slice(n0), ids);
      }
    }
    check(vm.status === 'ready', `final status ${vm.status}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${e?.stack ?? e}`);
    console.log(vm.log.join('').slice(-3000));
  } finally {
    vm.terminate();
    server.close();
  }
  console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e?.stack ?? e);
  process.exit(1);
});
