#!/usr/bin/env node
// Acceptance test for the in-browser Linux VM, run headless in Node.
//
//   node tools/vm_smoke.mjs [--dir vendor/linux] [--slug copy-file] [--quick]
//                           [--all] [--shell] [--trace] [--latency MS]
//                           [--verbose] [--worker dist/vm-worker.js]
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
//   --shell    check the terminal instead of the jobs: write the exercise
//              folder (putFiles), open a shell in it, the guest's clock and
//              /dev/stdout, click-to-run's keys over a half-typed line,
//              the manual (every page the lessons name, grep in a page, one
//              opened, scrolled and closed), compile and run the lesson's demo,
//              `make test` twice (no clock skew, no rebuild), edit the
//              solution in vi (onForeground, onFileChanged), a file changed
//              while another was watched (reported on WATCH), the p and t
//              tags of the reports (the page's writes and the terminal's),
//              a terminal save made while a page's write runs, a writer
//              holding the file open across one, a test job while a
//              program runs in the background (onPause) and while the shell
//              floods the console, then a reboot (onRebooted)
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
import { CLOSE_PAGER, commandKeys } from '../src/ui/shell-text.js';
import { LinuxVM } from '../src/vm/client.js';
import { extractDemos, makefileFor } from './build.mjs';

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
const shell = args.includes('--shell');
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
// Why this shim: worker.js runs the emulator in slices and schedules the
// next slice with a MessageChannel message (a zero-delay timer without the
// 4 ms clamp). In a browser, the page's messages to the worker interleave
// with those. Node drains up to 1000 MessageChannel messages before it
// looks at parentPort again, so the page's input (a PING, a key, a TOPEN)
// would wait ~20 s behind a busy guest, and the checks that time it (PING
// during a shell flood, the job watchdog) would fail for a reason no
// browser has. setImmediate yields to parentPort after each slice, as
// browsers do. It stays installed for every mode, not only --shell: the
// job modes also send while the guest may still be busy (the next job's
// tar and RUN right after a flooding job, PING after it), and the shim
// changes nothing but how soon such a message is handled, so leaving it
// out of a mode could only add waits no browser has.
globalThis.MessageChannel = class {
  constructor() {
    const port1 = { onmessage: null };
    this.port1 = port1;
    this.port2 = { postMessage: () => setImmediate(() => port1.onmessage?.({ data: 0 })) };
  }
};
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

// The terminal folder the site writes for an exercise (src/ui/sync.js,
// ensureFolder): the lesson's demos, the Makefile, the exercise files; here
// with the reference solution.
function exerciseFolder(name) {
  const ex = join(ROOT, 'exercises', name);
  const config = JSON.parse(readFileSync(join(ex, '.meta', 'config.json'), 'utf8'));
  const f = config.files;
  const folder = {
    Makefile: makefileFor({ ...config, extra_files: config.extra_files ?? [] }),
    [f.test]: readFileSync(join(ex, f.test), 'utf8'),
    [f.header]: readFileSync(join(ex, f.header), 'utf8'),
    [f.solution]: readFileSync(join(ex, f.example), 'utf8'),
    'ladder.h': readFileSync(join(ROOT, 'harness', 'ladder.h'), 'utf8'),
  };
  for (const extra of config.extra_files ?? []) folder[extra.split('/').pop()] = readFileSync(join(ex, extra), 'utf8');
  for (const demo of extractDemos(readFileSync(join(ex, 'README.md'), 'utf8'))) folder[demo.name] = demo.source;
  return { folder, solution: f.solution };
}

/** The manual pages the lessons name, as `2 open`. */
function pagesInLessons() {
  const pages = new Set();
  for (const s of readdirSync(join(ROOT, 'exercises'))) {
    const readme = join(ROOT, 'exercises', s, 'README.md');
    if (!existsSync(readme)) continue;
    for (const m of readFileSync(readme, 'utf8').matchAll(/`man (\d\w* [\w.-]+)`/g)) pages.add(m[1]);
  }
  return [...pages];
}

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Everything the shell printed, and a way to wait for some of it.
function shellWatch(vm) {
  const w = { text: '', events: [] };
  vm.onShellOutput = (bytes) => { w.text += Buffer.from(bytes).toString('latin1'); };
  vm.onShellExit = () => w.events.push('exit');
  vm.onForeground = (fg) => w.events.push(fg.busy ? `fg ${fg.name}` : 'fg -');
  vm.onPause = (paused) => w.events.push(paused ? 'pause' : 'resume');
  vm.onFileChanged = (c) => w.events.push({ ...c, text: c.data && Buffer.from(c.data).toString('utf8') });
  vm.onRebooted = () => w.events.push('rebooted');
  w.mark = () => w.text.length;
  w.until = async (what, test, ms) => {
    for (const end = performance.now() + ms; performance.now() < end; await sleep(50)) {
      const got = test();
      if (got) return got;
    }
    throw new Error(`timed out after ${fmt(ms)} waiting for ${what}; shell:\n${w.text.slice(-800)}`);
  };
  w.output = (re, ms = 30000, from = 0) => w.until(String(re), () => re.exec(w.text.slice(from)), ms);
  // Type a command line, wait for a marker it prints, return what it printed.
  w.run = async (line, ms = 60000) => {
    const tag = `done${Math.floor(Math.random() * 1e6)}`;
    const from = w.mark();
    vm.shellInput(`${line}\necho ${tag}=$((40+2))\n`);
    await w.output(new RegExp(`${tag}=42`), ms, from);
    return w.text.slice(from);
  };
  return w;
}

async function shellChecks(vm) {
  const w = shellWatch(vm);
  const { folder, solution } = exerciseFolder(slug);
  check(await vm.putFiles(slug, folder) === 0, `putFiles writes the ${slug} folder`);
  await vm.openShell(slug, { cols: 100, rows: 30 });
  await w.output(new RegExp(`learner@codeladder:~/${slug}\\$ `), 10000);
  check(true, `shell opens in ~/${slug} with the learner's prompt`);
  check(/^hi42\r?$/m.test(await w.run('echo hi$((6*7))')), 'echo in the shell');
  check(/uid=1001\(learner\)/.test(await w.run('id')), 'the shell runs as learner');
  const clock = Number(/^now=(\d+)\r?$/m.exec(await w.run('echo now=$(date +%s)'))?.[1]);
  check(Math.abs(clock - Date.now() / 1000) < 600, `the guest's clock is the page's (${new Date(clock * 1000).toISOString()})`);
  const stdout = await w.run('readlink /dev/stdout; echo hi | cat /dev/stdin');
  check(/^\/proc\/self\/fd\/1\r?$/m.test(stdout) && /^hi\r?$/m.test(stdout), '/dev/stdout and /dev/stdin exist', stdout);

  // Click-to-run types over whatever is half-typed at the prompt, even
  // with the cursor moved back.
  const typed = w.mark();
  vm.shellInput('echo half\x1b[D\x1b[D');
  await sleep(500);
  vm.shellInput(commandKeys('echo clean$((2+3))'));
  await w.output(/clean5/, 10000, typed);
  const cleared = await w.run('true');
  check(/^clean5\r?$/m.test(w.text.slice(typed)) && !/half/.test(cleared), 'click-to-run clears a half-typed line',
    w.text.slice(typed));

  // The manual: man finds each page the lessons name, and shows a page in
  // less, a screen at a time, until q (which a clicked command sends).
  const pages = pagesInLessons();
  const found = await w.run(`n=0; for p in ${pages.map((p) => `'${p}'`).join(' ')}; do man -w $p >/dev/null && n=$((n+1)); done; echo found=$n`);
  check(/^found=(\d+)\r?$/m.exec(found)?.[1] === String(pages.length), `man finds the ${pages.length} pages the lessons name`, found.slice(-600));
  const none = await w.run('man nosuchpage close -l </dev/null >/dev/null; echo status=$?');
  check(/No entry for nosuchpage in/.test(none) && /No entry for -l in/.test(none) && /status=5/.test(none), "man says which pages don't exist, -l after a name among them", none);
  const piped = await w.run('man -s 2 close open | grep -c O_EXCL');
  check(Number(/^(\d+)\r?$/m.exec(piped)?.[1]) > 0, 'grep finds words in a page, also in the second of two', piped);
  const functions = await w.run('man exit | head -1; man readdir | head -1');
  check(/^exit\(3\)/m.test(functions) && /^readdir\(3\)/m.test(functions), 'man exit and man readdir are about the C functions', functions);
  const opened = w.mark();
  vm.shellInput('man 2 open\n');
  await w.output(/open\(2\) +System Calls Manual +open\(2\)[^]*NAME[^]*\(q to quit, h for help\)/, 10000, opened);
  await w.until('less in the foreground', () => w.events.includes('fg less'), 10000);
  const scrolled = w.mark();
  vm.shellInput(' ');
  await w.output(/\(q to quit, h for help\)/, 10000, scrolled);
  vm.shellInput('v'); // would open the page in vi
  await w.output(/Command not available/, 10000, scrolled);
  vm.shellInput(`/half${CLOSE_PAGER}`);
  await w.until('less to leave the foreground', () => w.events.lastIndexOf('fg -') > w.events.indexOf('fg less'), 10000);
  check(/^read7\r?$/m.test(await w.run('echo read$((3+4))')), 'man 2 open is shown in less, and a clicked command closes it, a half-typed search as well');

  if (slug === 'copy-file') {
    const out = await w.run("gcc -Wall -Wextra -o upper upper.c && echo 'hello, kernel' | ./upper");
    check(/^HELLO, KERNEL\r?$/m.test(out), "the lesson's demo compiles and runs", out);
  }
  const made = await w.run('make test; echo make=$?', 300000);
  check(/All tests passed/.test(made) && /make=0/.test(made), '`make test` passes in the shell', made.slice(-1500));
  const again = await w.run('make test; echo make=$?', 300000);
  const skew = /Clock skew|in the future/;
  check(!skew.test(made) && !skew.test(again), 'make sees no clock skew', `${made}\n${again}`.slice(-2000));
  check(/All tests passed/.test(again) && !/ -o test_/.test(again), 'a second `make test` does not compile again',
    again.slice(-1500));

  // WATCH reports the file as it is now.
  const changes = () => w.events.filter((e) => typeof e === 'object' && e.name === solution);
  let before = changes().length;
  vm.watchFile(slug, solution);
  const first = await w.until('the report on WATCH', () => changes()[before], 10000);
  check(first.text === folder[solution], 'WATCH reports the file as it is');
  check(first.fromPage === true, "the file putFiles wrote is reported as the page's write (p)", JSON.stringify(first).slice(-300));

  // vi: busybox vi takes an Esc followed within milliseconds by more keys
  // for an escape sequence, so wait before :wq.
  before = changes().length;
  vm.shellInput(`vi ${solution}\n`);
  await w.until('vi in the foreground', () => w.events.includes('fg vi'), 10000);
  await sleep(500);
  vm.shellInput('Go/* edited in vi */\x1b');
  await sleep(300);
  vm.shellInput(':wq\r');
  const change = await w.until('the file change', () => changes()[before], 10000);
  check(change.dir === slug && change.text?.endsWith('/* edited in vi */\n'),
    'onFileChanged reports the file vi saved', JSON.stringify(change).slice(-300));
  check(change.fromPage === false, 'the file vi saved is reported as a change in the guest (t)');
  await w.until('vi to leave the foreground', () => w.events.lastIndexOf('fg -') > w.events.indexOf('fg vi'), 10000);
  check(true, 'onForeground: vi, then the shell again');

  // A change made while another file is watched (from another exercise's
  // terminal, say) is reported when the file is watched again.
  vm.watchFile(slug, 'Makefile');
  await w.run(`echo '/* from elsewhere */' >> ${solution}`);
  await sleep(500);
  before = changes().length;
  vm.watchFile(slug, solution);
  const rewatched = await w.until('the report on WATCH', () => changes()[before], 10000);
  check(rewatched.text?.endsWith('/* edited in vi */\n/* from elsewhere */\n') && rewatched.fromPage === false,
    'a change made while another file was watched is reported on WATCH (t)', JSON.stringify(rewatched).slice(-300));

  // A write of the page's to the watched file comes back as p, after the
  // PUT ended, and so does that write made again in the terminal; the
  // starting text put back from the terminal is then a change (t), and
  // after a change was reported, the page's last write made again is one
  // too (t).
  before = changes().length;
  let ended = null;
  const putStatus = await vm.putFiles(slug, { [solution]: rewatched.text }, {
    onEnd: (status) => { ended = { status, reports: changes().length }; },
  });
  const echoed = await w.until("the report of the page's write", () => changes()[before], 10000);
  check(putStatus === 0 && ended?.status === 0 && ended.reports === before && echoed.fromPage === true &&
    echoed.text === rewatched.text, "the page's write is reported after its PUT ended, as p", JSON.stringify(ended));
  await w.run(`cp ${solution} saved.c`);
  before = changes().length;
  await w.run(`cp saved.c ${solution}`);
  const same = await w.until("the report of the page's last write made again", () => changes()[before], 10000);
  check(same.text === rewatched.text && same.fromPage === true,
    "the page's last write made again in the terminal is p", JSON.stringify(same).slice(-300));
  check(await vm.putFiles(slug, { 'start.c': folder[solution] }) === 0, 'putFiles writes another file');
  before = changes().length;
  await w.run(`cp start.c ${solution}`);
  const putBack = await w.until('the report of the starting text', () => changes()[before], 10000);
  check(putBack.text === folder[solution] && putBack.fromPage === false,
    'the starting text put back from the terminal is a change (t)', JSON.stringify(putBack).slice(-300));
  before = changes().length;
  await w.run(`cp saved.c ${solution}`);
  const again2 = await w.until("the report of the page's last write made again after a change", () => changes()[before], 10000);
  check(again2.text === rewatched.text && again2.fromPage === false,
    "after a reported change, the page's last write made again in the terminal is a change (t)",
    JSON.stringify(again2).slice(-300));

  // A terminal save made while a page's write runs is never lost unseen:
  // clmux stops the learner's programs while tar runs, so the save lands
  // before tar (reported first) or after it (reported after the PUT), and
  // either way it comes back as a change (t). The big file only widens
  // the window.
  const savesSeen = [];
  for (const delay of ['0.02', '0.05', '0.1']) {
    before = changes().length;
    vm.shellInput(`sleep ${delay}; cp start.c ${solution}\n`);
    await vm.putFiles(slug, { 'big.bin': 'x'.repeat(8 << 20), [solution]: `${rewatched.text}/* editor ${delay} */\n` });
    await w.run('true');
    const saved = await w.until('the report of the terminal save', () =>
      changes().slice(before).find((c) => c.text === folder[solution] && c.fromPage === false), 10000).catch(() => null);
    savesSeen.push(saved ? 'reported' : 'lost');
  }
  await w.run(`rm -f big.bin; cp saved.c ${solution}`);
  check(savesSeen.every((s) => s === 'reported'), 'a terminal save made while a PUT runs is reported as a change (t)',
    savesSeen.join(', '));

  // A writer that keeps the file open (cat > file) brings no close event:
  // what it wrote is reported before the page's write runs, as a change.
  await w.run(`exec 3>${solution}; printf 'typed line 1\\n' >&3`);
  before = changes().length;
  let reportsAtEnd = null;
  await vm.putFiles(slug, { [solution]: `${rewatched.text}/* editor open */\n` }, {
    onEnd: () => { reportsAtEnd = changes().length; },
  });
  const unclosed = changes().slice(before, reportsAtEnd ?? before)
    .find((c) => c.text === 'typed line 1\n' && c.fromPage === false);
  await w.run(`exec 3>&-; cp saved.c ${solution}`);
  check(Boolean(unclosed), "what a writer still holding the file open wrote is reported before the page's write (t)",
    JSON.stringify(changes().slice(before)).slice(-300));

  // The folder moved away and back is watched again and its file sent:
  // clmux takes a read lease on it first (nobody is writing it).
  before = changes().length;
  await w.run(`cd .. && mv ${slug} ${slug}.away && mv ${slug}.away ${slug} && cd ${slug}`);
  const moved = await w.until('the report after the move', () => changes()[before], 10000);
  check(moved.text === rewatched.text, 'a folder moved away and back is watched again and its file sent',
    JSON.stringify(moved).slice(-300));

  // A test job while a program runs in the background: the terminal is
  // paused around the job, which passes.
  await w.run('yes > /dev/null &');
  const { files, timeout } = exerciseJob(slug);
  let at = w.events.length;
  const busy = await vm.runJob({ files, timeoutSeconds: timeout * 4 });
  const r = parseLadder(busy.output);
  check(busy.status === 0 && r.failed.length === 0 && r.passed > 0 && r.passed === r.started,
    `a test job passes while yes runs in the background (${r.passed}/${r.started} in ${fmt(busy.durationMs)})`,
    busy.output.slice(-1500));
  const pauses = w.events.slice(at).filter((e) => e === 'pause' || e === 'resume');
  check(pauses.join(' ') === 'pause resume', `onPause around the job (${pauses.join(', ')})`);
  check(/^yes=0\r?$/m.test(await w.run("kill %1; wait; echo yes=$(ps -o comm | grep -c '^yes$')")),
    'the background yes stops');

  // A flood in the shell, then a job: the job is not held back.
  const from = w.mark();
  vm.shellInput('yes\n');
  await w.until('a flood of y', () => w.text.length - from > 300000, 60000);
  at = w.events.length;
  const quickJob = await vm.runJob({ files: { 'run.sh': 'echo ok\n' }, timeoutSeconds: 10 });
  check(quickJob.status === 0 && quickJob.output === 'ok\n' && !quickJob.crashed,
    `a job runs during a flood in the shell (${fmt(quickJob.durationMs)})`, quickJob.output.slice(-300));
  // PING may wait behind what clmux has queued (up to 256 KiB of the flood).
  const pinged = performance.now();
  check(await vm.ping(30000), `PING answered during the flood (${fmt(performance.now() - pinged)})`);
  vm.shellInput('\x03');
  await sleep(500);
  check(/^calm9\r?$/m.test(await w.run('echo calm$((3*3))', 120000)), 'Ctrl-C stops the flood, the shell works');

  // A reboot: the session ends, onRebooted fires, a new shell works.
  const generation = vm.generation;
  at = w.events.length;
  await vm.reboot();
  await w.until('onRebooted', () => w.events.slice(at).includes('rebooted'), 10000);
  check(vm.generation > generation, `reboot: onRebooted (generation ${generation} -> ${vm.generation})`);
  check(await vm.putFiles(slug, folder) === 0, 'putFiles after the reboot');
  await vm.openShell(slug, { cols: 100, rows: 30 });
  const fresh = await w.run(`grep -c 'edited in vi' ${solution}`);
  check(/^0\r?$/m.test(fresh), 'a new shell after the reboot sees the folder as written, without the vi edit', fresh);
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

    if (shell) {
      await shellChecks(vm);
    } else {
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
        check(await vm.ping(5000), 'clmux answers PING');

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
        // The time limit ends the loop with SIGKILL, which can land in the
        // middle of a printf, so the output may end in a cut number (or a
        // bare newline): the check asks for long numbers on whole lines
        // and allows a partial last one (\d*$).
        check(flood.status === 137 && !flood.crashed && flood.durationMs < 16000 && vm.status === 'ready' &&
          /\n\d{5,}\n\d*$/.test(flood.output) && !flood.output.includes('Disabling IRQ'),
          `console flood ends at the time limit (status ${flood.status}, crashed ${flood.crashed})`,
          flood.output.slice(-500));

        // A fork loop outside any test, killed by the job's time limit, used
        // to outrun run-job's cleanup and leave every later job unable to fork.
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
