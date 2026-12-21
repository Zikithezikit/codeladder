# CodeLadder architecture

CodeLadder teaches the Linux system-call API (files, processes, pipes,
signals, threads, sockets) through small exercises written in C, in the
spirit of Exercism. It is a fully static website: a real 64-bit Linux
runs inside the browser, compiles the student's code with TinyCC and runs
the tests against the real kernel. No server, no accounts; progress lives
in `localStorage`. Every exercise can also be downloaded with one command
and run locally with `make test`, no browser involved.

Language: American English everywhere (UI, docs, exercises, comments).

## Repository layout

```
exercises/units.json        the ladder: ordered units and their exercises
exercises/<slug>/           one exercise (see docs/EXERCISES.md)
harness/ladder.h            the C test harness every test file uses
image/                      how the Linux guest is built (Docker, pinned versions)
  assemble_rootfs.sh          riscv64 Alpine rootfs from packages (no emulation needed)
  fetch_sources.sh            the packages' recipes, sources and exact .apk files
  guest/                      init (rc, inittab) and the run agent
  licenses/                   license texts of the guest's components
  packages.lock               the Alpine package versions in the guest
  build.sh                    builds everything below into image/out/; its
                              `sources` step packs the guest's complete
                              corresponding source (see vendor/linux/SOURCES.md)
image/clangd/               how clangd is built for the browser (build.sh, patch)
vendor/clangd/              clangd as served to browsers (built, committed):
  clangd.js, clangd.wasm.gz   clangd (LLVM, Apache-2.0 WITH LLVM-exception), gzipped
                              because Cloudflare Pages refuses files over 25 MiB
  include/, musl/             clang's freestanding headers and the guest's /usr/include
  LICENSE.TXT, SOURCES.md
vendor/linux/               the guest as served to browsers (built, committed)
  tinyemu.js, tinyemu.wasm    TinyEMU (MIT) compiled with emscripten
  bbl64.bin, kernel-riscv64.bin   boot loader and Linux 4.15 (GPL-2.0) from TinyEMU's
                              diskimage-linux-riscv-2018-09-23 (sources + patches linked)
  rootfs/                     the root filesystem in TinyEMU's 9p-over-HTTP format
  vm.cfg                      TinyEMU machine config
  licenses/                   license texts (a copy of image/licenses/)
  SOURCES.md                  licenses and where each component's source is
src/                        the web app (ES modules, bundled by esbuild)
tools/                      build, packaging and checking scripts
dist/                       build output (git-ignored), deployed by Cloudflare Pages
```

## The guest

- Machine: TinyEMU `riscv64`, 192 MiB RAM, virtio console (`hvc0`), root
  filesystem over virtio-9p, served from `/linux/rootfs/` on the site.
- Kernel: Linux 4.15 with TinyEMU's patches (same as Bellard's JSLinux).
  No SMP, no SysV IPC, no POSIX message queues. Has futex, epoll,
  signalfd, timerfd, eventfd, Unix and INET sockets (loopback), tmpfs,
  /dev/shm, /proc.
- Userland: Alpine edge riscv64: musl, busybox (`sh`, `vi`), TinyCC
  (`tcc`), musl-dev headers, GNU make, strace.
- `/usr/bin/gcc` (`image/guest/gcc`, also as `cc`) is a sh wrapper that
  runs `tcc` with gcc's usual flags, so lesson commands and the exercise
  Makefile work as written: it drops `-O*` and `-std=` values other than
  `c11`/`gnu11` (tcc then compiles C99), passes everything else to `tcc`,
  and stops on `-fsanitize=*` with `gcc: -fsanitize needs gcc or clang on
  a real Linux machine (this is TinyCC)` (exit 1).
- `/etc/codeladder/rc` mounts proc/sys/dev/devpts, tmpfs on /dev/shm,
  /run, /work and /home, makes `/home/student` and `/home/learner`, brings
  up `lo`.
- The terminal's shell runs as `learner` (uid 1001, home
  `/home/learner`). `/etc/profile` gives its login shell the prompt
  `learner@codeladder:<cwd>$ ` and the same three `ulimit` values as jobs.
- `/etc/codeladder/agent` runs on the console as root (see "Running a
  job"). Jobs run as the unprivileged user `student` (uid 1000) with
  `ulimit -u 64 -v 262144 -f 16384` and a wall-clock limit (busybox
  `timeout -s KILL`, see "Time limits"). Leftover `student` processes
  are killed after each job.

## Running a job

The page drives the guest over the console, one command per line. The
agent's replies are framed with the ASCII record separator (RS, 0x1E):

```
page -> guest:  RUN <id> <timeout-seconds>\n
guest -> page:  <RS>CLBEGIN <id>\n ... output of run.sh ... \n<RS>CLEND <id> <status>\n
page -> guest:  PING <id>\n          guest -> page: <RS>CLPONG <id>\n
at boot:        <RS>CLREADY\n
```

Before `RUN`, the page imports `job-<id>.tar` into the guest's `/tmp`
with TinyEMU's `fs_import_file` (the 9p server lives in the page, so this
is a memory copy). The tar (plain ustar) holds the job files:
`<solution>.c`, `<header>.h`, `test_<x>.c`, `ladder.h`, any extra files,
and `run.sh`:

```sh
mkdir -p tmp
echo "@@COMPILE"
if tcc -Wall -o test <test.c> <solution.c> -lpthread 2>&1; then
  echo "@@COMPILED 0"
else
  echo "@@COMPILED 1"
  exit 0
fi
TMPDIR=$PWD/tmp LADDER_FORMAT=machine LADDER_TIMEOUT=<per-test seconds> ./test
```

The agent unpacks it into a fresh `/work/job`, runs `sh ./run.sh` as
`student`, and frames the output. `<status>` is run.sh's exit status;
137 means the job's time limit killed it (the page then reports a
timeout), and 254 means `/tmp/job-<id>.tar` was missing or could not be
unpacked (run.sh never ran; the CLBEGIN and CLEND lines come back with
nothing between them). The console is a tty: the page must strip `\r`
before `\n`.

### Time limits

An exercise's `timeout_seconds` (default 10) sets three limits:

- per test: the harness kills a test that runs longer than
  `LADDER_TIMEOUT` = max(2, floor(timeout_seconds / 2)) seconds
  (`perTestTimeout()` in `src/runner/run.js`; the downloaded Makefile and
  `tools/check_exercises.py` use the same formula);
- per job: the runner sends `RUN <id> <timeout_seconds + 15>`, the 15 s
  (`COMPILE_ALLOWANCE_SECONDS`) being for TinyCC, and the agent kills
  run.sh after that many seconds (status 137);
- watchdog: if the guest has not answered 20 s after the job's limit
  (more while it is still downloading files), the page reboots the VM
  and reports the job as `crashed`.

TinyCC diagnostics look like `file.c:12: warning: message` and
`file.c:12: error: message` (sometimes `In file included from ...:`).

The test output protocol (`@@LADDER` records, fields separated by 0x1F)
is documented at the top of `harness/ladder.h`.

## In the browser: `src/vm/` and `src/runner/`

`src/vm/` owns the emulator. It runs TinyEMU in a dedicated Web Worker
(`dist/vm-worker.js`) so the page never freezes.

```js
import { LinuxVM } from './vm/client.js';
const vm = new LinuxVM({ base: '/linux/' });   // nothing loads until boot()
vm.onStatus = (s) => {};       // 'idle' | 'loading' | 'booting' | 'ready' | 'busy' | 'crashed'
vm.onProgress = (p) => {};     // {loadedBytes, phase} while downloading/booting
await vm.boot();               // resolves at CLREADY
const out = await vm.runJob({ files: {'name': Uint8Array|string, ...}, timeoutSeconds });
// out = { status: <number>, output: '<text between CLBEGIN and CLEND, \r stripped>',
//         timedOut: status === 137, crashed: <bool>, truncated: <bool>, durationMs }
// crashed jobs have status -1 and the output that arrived; output is cut
// after 4 Mi characters (truncated: true). runJob rejects only if Linux
// cannot boot at all.
await vm.reboot();             // fresh machine (after a crash or a hung guest)
vm.terminal(onData) / vm.sendInput(text)   // raw console, for an optional terminal view
```

`runJob` imports the tar with `fs_import_file`, sends `RUN`, and collects
output. The worker is a module worker; by default `client.js` loads it
from `../vm-worker.js` relative to `base`, and the worker imports
`tinyemu.js` from `base`. Reboot means a fresh worker (and wasm instance).
If the guest does not answer within `timeoutSeconds + 20` (extended by up
to 120 s while the guest waits on file downloads), the VM is rebooted and
the job reported as `crashed`. Only one job at a time; `runJob` queues.

Self-healing: after a job ends with 254 (archive not unpacked), 137, or
"can't fork" output, `LinuxVM` probes the guest's health and, if it is
wedged, reboots and re-runs the job once (not for time-limit kills). The
guest agent itself kills every `student` process after each job and
deletes what the job left in /tmp, /var/tmp, /dev/shm and /home/student.
The worker boots the kernel with `noirqdebug`, so a job that prints
without end cannot make the kernel disable the console interrupt.

Deploys: the worker requests every guest file with `?v=<linux hash>`. If
the service worker already serves a different Linux build, it answers 409
with `X-CodeLadder-Stale-Linux`; `LinuxVM` then restarts the machine on
the current build and re-runs the job, so one machine never mixes files
of two builds (the root filesystem's file names are sequential ids).

`src/runner/` turns an exercise + the student's code into a job and the
job's output into a result for the UI:

```js
import { runExercise } from './runner/run.js';
const result = await runExercise(vm, exercise, sourceCode);
result = {
  status: 'passed' | 'failed' | 'compile-error' | 'timeout' | 'crashed' | 'internal-error',
  compile: { ok, output, diagnostics: [Diagnostic] },
  tests: [{ id, description, status: 'pass' | 'fail' | 'crash' | 'timeout' | 'not-run',
            output: '<what the test printed>', failure: null | Failure,
            signal: null | {number, name}, warnings: [Warning] }],
  summary: { passed, failed, total },
  durationMs,
  timeLimitSeconds,   // the job's limit (timeout_seconds + compile allowance)
  outputFlood?,       // true: the job printed without end and Linux was restarted
  truncated?,         // true: output was cut after 4 Mi characters
}
Diagnostic = { file, line, severity: 'error' | 'warning', message, hint: null | Hint }
Failure    = { line, kind, expr, expected, actual, errno?, hint? }   // from @@LADDER FAIL
             // kind: int oct bool str mem file null notnull syscall errno exit setup
Warning    = { kind: 'fd-leak' | 'zombie' | 'child-running', detail, hint: Hint }
Hint       = { id, title, explanation, fix }               // from src/mentor
```

Tests that never started are `not-run` (ids come from the exercise's
`tests` list).

## The automated mentor: `src/mentor/`

Feedback that explains *why*, written for students learning systems
programming:

1. `diagnostics.js`: `parseDiagnostics(output)` parses TinyCC output into
   Diagnostics and attaches hints for common compile errors (implicit
   declaration of a function = missing `#include`, with the right header
   for each Linux API function; incompatible pointer types; etc.).
2. `lint.js`: `lint(source)` -> `[Finding]`. A small C tokenizer plus
   rules for Linux API mistakes: ignored return values of system calls,
   `read`/`write` results used as if complete, missing `_exit` after a
   failed `exec` in a child, `exit` instead of `_exit` in a forked child,
   non-async-signal-safe calls (printf, malloc) inside signal handlers,
   `signal()` instead of `sigaction()`, a signal flag not declared
   `volatile sig_atomic_t`, `O_CREAT` without a mode argument, buffers
   from `read` used as strings without a `'\0'`, `sizeof` on a pointer
   used as a buffer size, `fork` without any `wait`/`waitpid`, pipe ends
   not closed, and more. Finding = `{ rule, line, column, severity:
   'warning' | 'info', title, explanation, fix }`.
3. `hints.js`: `explainErrno(name)`, `explainSignal(name)`,
   `explainWarning(kind)`, `explainTimeout()`, `explainDiagnostic(message)`
   -> `Hint`. Every common errno a beginner meets, every signal a test can
   die from (SIGSEGV, SIGPIPE, SIGABRT, SIGBUS, SIGFPE, SIGKILL...), fd
   leaks, zombies, still-running children.

## UI: `src/`

- Hash router: `#/` (the ladder), `#/ex/<slug>`, `#/about`, `#/local`
  (how to work locally).
- Exercise page: instructions (README.md rendered) beside a CodeMirror 6
  editor (C mode) with tabs for the editable `.c`, the read-only `.h` and
  the read-only test file.
  Run tests (Ctrl/Cmd+Enter), reset to the stub. A status chip shows the
  Linux VM state ("Linux: booting... 2.1 s", "Linux: ready"). Results:
  per-test status with failure details (expected/actual, errno names),
  compile diagnostics with hints (click jumps to the line), mentor lint
  findings, fd-leak/zombie warnings with explanations, crash signals and
  timeouts explained.
- Editor settings below the editor, kept in `localStorage` key
  `codeladder:editor` (`src/editor-settings.js`): "Vim keys"
  (`@replit/codemirror-vim`; `:w` runs the tests, `:format` formats,
  `gd`/`gr`/`K` go to a definition, list references, show documentation)
  and "C assistant" (on by default).
- "Work locally" box on every exercise page with a copy button:
  `curl -fsSL https://codeladder.pages.dev/dl/<slug>.tar.gz | tar xz && cd <slug> && make test`
  and a link to download the tarball directly.
- Progress (`src/progress.js`): `localStorage` key `codeladder:v1`,
  `{version: 1, exercises: {slug: {code, status: 'started'|'passed', passedAt, runs, updatedAt}}}`.
  Autosave (debounced). Export/import JSON. Several open tabs merge on
  every write and sync through the `storage` event; a document with a
  newer version is never overwritten, and an unreadable one is first
  copied to `codeladder:v1:unreadable:<ISO date>`. Failed writes (quota)
  show a storage warning banner.
- The VM starts booting in the background as soon as an exercise page is
  opened; the first visit downloads ~5-15 MB lazily (kernel + the files
  the boot and tcc touch), cached by the service worker afterwards.

## The C assistant: `src/lsp/`

clangd 21, compiled to WebAssembly by `image/clangd/build.sh` (emscripten,
pthreads, Asyncify), runs in a module Web Worker (`dist/lsp-worker.js`,
from `src/lsp/worker.js`). The editors talk to it through
`@codemirror/lsp-client` (`src/lsp/client.js`): completions with argument
placeholders and automatic `#include` insertion, hover documentation,
signature help, live diagnostics, go to definition (F12), references
(Shift-F12), rename (F2) and formatting (Shift-Alt-F).

- One clangd serves the whole visit. It starts the first time an exercise
  page opens with the assistant on: the worker downloads
  `clangd/clangd.wasm.gz` (inflated with `DecompressionStream`) and
  `clangd/headers.json.gz`, writes the headers into clangd's in-memory
  file system and starts it. The status line below the editor shows the
  download progress.
- clangd's threads share memory, so the page must be cross-origin
  isolated: `_headers` sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Without isolation (or
  without WebAssembly, workers or `DecompressionStream`) the editor works
  as before and the status line says why the assistant is unavailable.
  A page shell cached by an older service worker can lack these headers;
  `src/main.js` then reloads once (per tab session) when the new service
  worker takes over.
- Transport: clangd reads stdin, which in a worker cannot block. The patch
  `image/clangd/0001-wait-for-stdin.patch` makes clangd await
  `Module.stdinReady()` before each read (Asyncify suspends it), and the
  worker feeds one framed chunk per read (`src/lsp/framing.js`).
- Files: each exercise's files live at `/work/<slug>/` (the header, the
  tests, `ladder.h`; the editors send their own text with `didOpen`).
  `/work/compile_flags.txt` matches the guest's compiler:
  `--target=riscv64-alpine-linux-musl -std=gnu11 -Wall -Wextra -pthread`,
  with the guest's musl headers in `/usr/include` and clang's own
  freestanding headers in `/clang-resource/include`. Like the guest (and
  unlike the downloaded Makefile) it does not define `_GNU_SOURCE`.
- Caching: `/clangd/*` is cache-first in a service worker cache named after
  a hash of `vendor/clangd`; the worker asks with `?v=<hash>`.

## Downloads: `dist/dl/<slug>.tar.gz`

Built by `tools/build.mjs` for every exercise. Unpacks to `<slug>/`:

```
<slug>/README.md       instructions + "Running the tests" section
<slug>/<solution>.c    the stub
<slug>/<header>.h
<slug>/test_<x>.c
<slug>/ladder.h
<slug>/Makefile        `make test` (default), `make sanitize`, `make clean`
```

Makefile: `CC ?= cc`, `CFLAGS ?= -std=gnu11 -Wall -Wextra -g`,
`override CPPFLAGS += -D_GNU_SOURCE` (musl on the site declares the
POSIX and Linux functions without feature macros; this keeps glibc
alike even if the student sets a strict `-std=c11`), `LDLIBS = -pthread`,
`LADDER_TIMEOUT ?=` the website's per-test limit (see "Time limits");
`make test` builds and runs the tests with human-readable output;
`make sanitize` adds `-fsanitize=address,undefined`. Works with gcc and
clang on any Linux (x86_64, aarch64, ...), and in WSL.

## Caching: `src/sw.js`

Cache-first for `/linux/*` (one cache per hash of `vendor/linux`, filled
in the background once Linux is in use; see "Deploys" above),
cache-first for `/clangd/*` (one cache per hash of `vendor/clangd`),
stale-while-revalidate for the app shell and `/exercises/*` (every
exercise is precached at install, so the site works offline after the
first visit). Cloudflare Pages redirects `/x.html` to `/x`, which it would
do to every exercise's `README.html`; the worker stores such a redirected
response as a plain copy under the name the page asks for (navigations
are never answered from a redirected response). A new deploy is picked
up on the next page load after the new service worker installs.

`public/404.html` makes Pages answer missing paths with a real 404.
Without it Pages treats the site as a single-page app and answers every
missing path with `index.html` and status 200, which the cache-first
rules above could store in place of a guest or clangd file. The app uses
hash routes, so it does not need that fallback.

## Build and licenses

`tools/build.mjs` is strict by default (Cloudflare Pages runs
`npm run build`): a missing exercise, mentor module, `src/vm/worker.js`,
`vendor/linux/` or `vendor/clangd/`, or a bundled npm package without a license file,
fails the build. `--allow-missing` makes a draft build that warns
instead. Besides the site it writes `dist/THIRD_PARTY_LICENSES.txt`, the
license texts of every npm package in the bundles (found through
esbuild's metafile). The guest's licenses are `dist/linux/licenses/` and
`dist/linux/SOURCES.md`; clangd's are `dist/clangd/LICENSE.TXT` and
`dist/clangd/SOURCES.md`.

## Checks

- `python3 tools/check_exercises.py [--guest]`: reference solutions pass
  under host gcc with ASan/UBSan and without harness warnings, stubs
  build, and (with `--guest`) solutions pass in the real guest with tcc,
  every lesson's demo program compiles there with the guest's `gcc`, and
  the guest has `make` and the `learner` user.
- `npm test`: JS unit tests (`node --test`).
- `node tools/vm_smoke.mjs [--all]`: exercises in the browser's wasm
  Linux, headless in Node.
- `.github/workflows/ci.yml` runs `npm test`, `npm run build` (strict),
  the host checks and `node tools/vm_smoke.mjs --all`.
