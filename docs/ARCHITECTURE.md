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
image/                      how the Linux guest is built (Docker, reproducible)
  assemble_rootfs.sh          riscv64 Alpine rootfs from packages (no emulation needed)
  guest/                      init (rc, inittab) and the run agent
  build.sh                    builds everything below into image/out/
vendor/linux/               the guest as served to browsers (built, committed)
  tinyemu.js, tinyemu.wasm    TinyEMU (MIT) compiled with emscripten
  bbl64.bin, kernel-riscv64.bin   boot loader and Linux 4.15 (GPL-2.0) from TinyEMU's
                              diskimage-linux-riscv-2018-09-23 (sources + patches linked)
  rootfs/                     the root filesystem in TinyEMU's 9p-over-HTTP format
  vm.cfg                      TinyEMU machine config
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
- Userland: Alpine edge riscv64: musl, busybox, TinyCC (`tcc`, also as
  `cc`), musl-dev headers, strace.
- `/etc/codeladder/rc` mounts proc/sys/dev/devpts, tmpfs on /dev/shm,
  /run, /work and /home, brings up `lo`.
- `/etc/codeladder/agent` runs on the console as root (see "Running a
  job"). Jobs run as the unprivileged user `student` (uid 1000) with
  `ulimit -u 64 -v 262144 -f 16384` and a wall-clock limit (busybox
  `timeout -s KILL`). Leftover `student` processes are killed after each
  job.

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
timeout). The console is a tty: the page must strip `\r` before `\n`.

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
}
Diagnostic = { file, line, severity: 'error' | 'warning', message, hint: null | Hint }
Failure    = { line, kind, expr, expected, actual }        // from @@LADDER FAIL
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
  editor (C mode) with tabs for the editable `.c` and the read-only `.h`.
  Run tests (Ctrl/Cmd+Enter), reset to the stub. A status chip shows the
  Linux VM state ("Linux: booting... 2.1 s", "Linux: ready"). Results:
  per-test status with failure details (expected/actual, errno names),
  compile diagnostics with hints (click jumps to the line), mentor lint
  findings, fd-leak/zombie warnings with explanations, crash signals and
  timeouts explained.
- "Work locally" box on every exercise page with a copy button:
  `curl -fsSL https://codeladder.pages.dev/dl/<slug>.tar.gz | tar xz && cd <slug> && make test`
  and a link to download the tarball directly.
- Progress (`src/progress.js`): `localStorage` key `codeladder:v1`,
  `{version: 1, exercises: {slug: {code, status: 'started'|'passed', passedAt, runs}}}`.
  Autosave (debounced). Export/import JSON.
- The VM starts booting in the background as soon as an exercise page is
  opened; the first visit downloads ~5-15 MB lazily (kernel + the files
  the boot and tcc touch), cached by the service worker afterwards.

## Downloads: `dist/dl/<slug>.tar.gz`

Built by `tools/build.mjs` for every exercise. Unpacks to `<slug>/`:

```
<slug>/README.md       instructions + "Running the tests" section
<slug>/<solution>.c    the stub
<slug>/<header>.h
<slug>/test_<x>.c
<slug>/ladder.h
<slug>/Makefile        `make test` (default), `make clean`
```

Makefile: `CC ?= cc`, `CFLAGS ?= -std=gnu11 -Wall -Wextra -g`,
`LDLIBS = -pthread`; `make test` builds and runs the tests with
human-readable output; `make sanitize` adds `-fsanitize=address,undefined`.
Works with gcc and clang on any Linux (x86_64, aarch64, ...), and in WSL.

## Caching: `src/sw.js`

Cache-first for `/linux/*` (versioned by a hash of `vendor/linux`),
stale-while-revalidate for the app shell and `/exercises/*`.

## Checks

- `python3 tools/check_exercises.py [--guest]`: reference solutions pass
  under host gcc with ASan/UBSan and without harness warnings, stubs
  build, and (with `--guest`) solutions pass in the real guest with tcc.
- `npm test`: JS unit tests (`node --test`).
- `.github/workflows/ci.yml` runs the host checks, `npm test` and the build.
