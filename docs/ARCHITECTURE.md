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
exercises/units.json        the lessons: ordered units and their exercises
exercises/<slug>/           one exercise (see docs/EXERCISES.md)
harness/ladder.h            the C test harness every test file uses
image/                      how the Linux guest is built (Docker, pinned versions)
  assemble_rootfs.sh          riscv64 Alpine rootfs from packages (no emulation needed)
  man_pages.sh                which manual pages the guest has; makes one for each busybox
                              command (busybox_pages.awk, busybox_pages.txt) and man's index
  fetch_sources.sh            the packages' recipes, sources and exact .apk files
  guest/                      init (rc, inittab, profile), clmux (the console
                              multiplexer, C), run-job (runs a test job), the gcc
                              wrapper for TinyCC, the script around mandoc's man,
                              and the manual pages of gcc and ulimit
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
  styles.css, styles/         the stylesheet: styles.css imports xterm's rules, the
                              two fonts and one file per part of the site (tokens,
                              base, header, home, lesson, exercise, results,
                              terminal, pages), bundled into one dist/styles.css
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
  (`tcc`), musl-dev headers, GNU make, strace, `man` (mandoc) and `less`.
- The manual (`image/man_pages.sh`) has about 1,900 pages: sections 2 to
  7 of the Linux man-pages project, and a page for every command here.
  BusyBox describes all its commands in one page, so each gets its own,
  cut from that one. The shell's built-ins have their POSIX pages, in
  section 1p, after the others: `man kill` is about this `kill`. `gcc` and
  the shell's `ulimit` have pages written for this guest (`image/guest/`).
  What the packages say about commands the guest lacks is left out.
- `/usr/local/bin/man` (`image/guest/man`) is a sh script around mandoc's
  `man`. Into a pipe or a file it writes plain text: mandoc marks bold
  letters there too (`N`, backspace, `N`), and `man 2 open | grep O_EXCL`
  would find nothing. It opens several pages (`man -a kill`) one after the
  other, since mandoc unpacks only the first, and it shows section 3 for
  `man exit`, `man readdir` and `man syslog`, whose pages in section 2 are
  about other functions. `man break` is the shell's `break`, for the same
  reason.
- `/usr/bin/gcc` (`image/guest/gcc`, also as `cc`) is a sh wrapper that
  runs `tcc` with gcc's usual flags, so lesson commands and the exercise
  Makefile work as written: it drops `-O*` and `-std=` values other than
  `c11`/`gnu11` (tcc then compiles C99), passes everything else to `tcc`,
  and stops on `-fsanitize=*` with `gcc: -fsanitize needs gcc or clang on
  a real Linux machine (this is TinyCC)` (exit 1).
- `/etc/codeladder/rc` sets the clock from `codeladder.epoch=<seconds>`
  on the kernel command line (the page's time; the machine has no clock
  of its own and starts in 1970 without it, as in the native build),
  mounts proc/sys/dev/devpts, makes `/dev/fd` and `/dev/stdin`,
  `/dev/stdout`, `/dev/stderr` (links into `/proc/self/fd`), mounts tmpfs
  on /dev/shm, /run, /work and /home (64 MiB, the terminal's exercise
  folders), makes `/home/student` and `/home/learner`, brings up `lo`.
  `/tmp` stays the page's 9p file system: the page imports files there.
- The terminal's shell runs as `learner` (uid 1001, home
  `/home/learner`). `/etc/profile` gives its login shell the prompt
  `learner@codeladder:<cwd>$ `, the same three `ulimit` values as jobs,
  and `TMPDIR=$HOME/.tmp` (learner cannot always write to the 9p `/tmp`).
  `LESS` holds the options of `less`, with a bottom line that says how to
  leave it and fits a phone. `LESSSECURE_DISALLOW` switches off its keys
  that start other programs (`v`, `!`): the page would go on taking the
  terminal for less's, where a click types `q`.
- `/etc/codeladder/clmux` runs on the console as root, started by
  `/etc/inittab` (respawned if it dies): a static C program
  (`image/guest/clmux.c`, built by the `clmux` step of `image/build.sh`)
  that multiplexes test jobs, the terminal's shell, file transfer and
  file-change reports over the one console (see "The console protocol").
- `/etc/codeladder/run-job` runs one test job for clmux (see "Running a
  job"). Jobs run as the unprivileged user `student` (uid 1000) with
  `ulimit -u 64 -v 262144 -f 16384` and a wall-clock limit (busybox
  `timeout -s KILL`, see "Time limits"). Leftover `student` processes
  are killed after each job.

## Running a job

The page drives the guest over the console, one command per line (the
whole protocol is in "The console protocol" below). clmux's replies are
framed with the ASCII record separator (RS, 0x1E):

```
page -> guest:  RUN <id> <timeout-seconds>\n
guest -> page:  <RS>CLBEGIN <id>\n ... output of run.sh ... \n<RS>CLEND <id> <status>\n
page -> guest:  PING <id>\n          guest -> page: <RS>CLPONG <id>\n
at boot:        <RS>CLVERSION 2\n<RS>CLREADY\n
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

clmux runs `run-job <id> <timeout>` on a pseudo-terminal of its own (so
run.sh's output goes to a terminal, line-buffered, as when it went
straight to the console) and copies what it prints between CLBEGIN and
CLEND unchanged. run-job unpacks the tar into a fresh `/work/job`, runs
`sh ./run.sh` as `student`, kills what the job left behind and exits with
run.sh's status. clmux sends CLEND once nothing holds the job's terminal
any more, or 1 s after run-job exited (not counting time the console was
still taking queued output), or once it has read 128 KiB from the job's
terminal since run-job exited (more than the terminal can hold): a
process that escaped the cleanup cannot hold CLEND back, however fast it
writes, and its terminal is closed under it. `<status>` is
run.sh's exit status; 137 means the job's time limit killed it (the page
then reports a timeout), and 254 means `/tmp/job-<id>.tar` was missing or
could not be unpacked (run.sh never ran; the CLBEGIN and CLEND lines
come back with nothing between them). The console is a tty: the page
must strip `\r` before `\n`.

### Time limits

An exercise's `timeout_seconds` (default 10) sets three limits:

- per test: the harness kills a test that runs longer than
  `LADDER_TIMEOUT` = max(2, floor(timeout_seconds / 2)) seconds
  (`perTestTimeout()` in `src/runner/run.js`; the downloaded Makefile and
  `tools/check_exercises.py` use the same formula);
- per job: the runner sends `RUN <id> <timeout_seconds + 15>`, the 15 s
  (`COMPILE_ALLOWANCE_SECONDS`) being for TinyCC, and run-job kills
  run.sh after that many seconds (status 137; if TinyCC was not done by
  then, the page says it may still be downloading on a slow connection);
- watchdog: if the guest has not answered 20 s after the job's limit
  (more while it is still downloading files), the page reboots the VM
  and reports the job as `crashed`.

### The console protocol

Every line ends in `\n`; each reply from the guest is one line that
starts with RS (0x1E) (the console turns `\n` into `\r\n`). Terminal
bytes travel only as base64 inside `CLTOUT`/`TIN`, so nothing a program
prints in the terminal (RS, NUL, escape sequences, a binary file) can be
taken for a frame. Folder and file names (`<dir>`, `<name>`) are plain
names (letters, digits, `.`, `_`, `-`; not starting with `.`) under
`/home/learner`; `<id>` is chosen by the page and echoed back.

| page → guest | meaning |
|---|---|
| `RUN <id> <timeout>` | run the job `/tmp/job-<id>.tar` (see "Running a job") |
| `PING <id>` | answered with `CLPONG <id>` |
| `TOPEN <id> <dir>` | end the current shell session (SIGHUP and SIGCONT to every process in its session, SIGKILL to those left 1 s later) and start `sh -l` as `learner` on a new pseudo-terminal in `/home/learner/<dir>` (`/home/learner` if there is no such folder); there is no separate close command |
| `TIN <base64>` | bytes for the shell's terminal (typed keys, Ctrl-C as 0x03); lines up to 64 KiB |
| `TSIZE <cols> <rows>` | the terminal's size (`TIOCSWINSZ`, so programs get SIGWINCH); kept for later sessions |
| `PUT <id> <dir>` | unpack `/tmp/put-<id>.tar` (imported by the page) into `/home/learner/<dir>`, creating it, as `learner` (so everything is learner's), with the guest's time as the files' time (`tar -m`: the page's clock and the guest's differ, and `make` must not see files in the future); the tar is deleted. While tar runs, every `learner` process is stopped, as for a job but with no `CLPAUSE`, and before tar starts a change the watch has queued is reported, and so is the watched file (if the `PUT` is into its folder) when it differs from what was last sent: a writer that has not closed it yet (`cat > a.c`, `exec 3>a.c`) brings no event. So a save closed before tar is reported first, and one the pause holds back lands after tar and is reported after `CLPUT`. Not reported: what a writer holding the file open across the `PUT` (or a save stopped between its open and its close) writes after it: tar replaces the file, so that goes into the old one, and its close reports tar's file. The stop and continue are visible to the learner's programs, on every `PUT`: calls never restarted after a stop (`sigtimedwait`, `sigwaitinfo`, `epoll_wait`, `semop`; see signal(7)) return `EINTR`, and a parent gets `SIGCHLD` with `CLD_STOPPED` and `CLD_CONTINUED` for its children (`strace` shows them). A shell that exited just before or during the `PUT` is hung up (`CLTEXIT`) only after `CLPUT`: ending its session sends SIGCONT, which would let a program that ignores SIGHUP save under tar. Before tar runs, clmux reads the archive and fingerprints each regular file it puts at the top of the folder (64-bit FNV-1a of the content, and the size); if tar ends with status 0, those fingerprints replace the earlier ones for the same files, in a table of the last 128 files written (the oldest dropped first); a failed `PUT` records nothing and drops the records of its files (tar may have written some), a file over 200 000 bytes drops its record, and so does a `CLFILE` tagged `t` for the file. The `CLFILE` tag compares against this table |
| `WATCH <dir> <name>` | send `/home/learner/<dir>/<name>` as it is now (`CLFILE`, nothing if there is no such file), then report its changes; one watch at a time, a new `WATCH` replaces it. The watch follows the folder: if it is moved away, removed, or made again (`mv`, `rm -r`, `cp -r`, a `PUT` after a restart), the folder of that name is watched again once it exists (not for an event older than the `WATCH` about the folder it already watches, such as the creation of a folder made by the `PUT` that `WATCH` waited for: the file is sent once). A folder watched again (made by `mkdir` or tar, moved in, or after an inotify queue overflow) may still be being filled: its file is sent at once only if no process has it open for writing (checked with a read lease, `F_SETLEASE`, held while it is read); otherwise its close brings it; meanwhile the lease is tried again every 250 ms, and after 5 s the file is sent as it is (a writer may never close it: `exec 3>>a.c`). The retries pause while a job or `PUT` runs; a new `WATCH` ends them |

| guest → page | meaning |
|---|---|
| `CLVERSION <n>` | the protocol version clmux speaks, sent just before every `CLREADY` (now `2`; `PROTOCOL_VERSION` in `clmux.c` and `src/vm/protocol.js`; 2 added the `CLFILE` tag). A page that gets no `CLVERSION` or another number treats the guest as a Linux of another build (see "Deploys" under "In the browser") |
| `CLREADY` | clmux (re)started; a job or shell session in progress is gone |
| `CLPONG <id>` | reply to `PING` |
| `CLBEGIN <id>` ... `CLEND <id> <status>` | a job's output, unchanged, in between (see "Running a job") |
| `CLPAUSE 1`, `CLPAUSE 0` | before CLBEGIN: every `learner` process is stopped (SIGSTOP); after CLEND: they run again (SIGCONT) |
| `CLTOUT <base64>` | output of the shell's terminal, at most 3072 bytes per frame |
| `CLTOPEN <id>` | the session `TOPEN <id>` asked for is running (no program in the foreground) |
| `CLTEXIT` | the shell ended by itself (`exit`, Ctrl-D) or could not start; the page offers a new one (`TOPEN`). It names no session: while a `TOPEN` is pending the page ignores it (it is the end of the session being replaced, which may arrive just before clmux reads the `TOPEN`), and a new shell that could not start is caught by the page's time limit on `CLTOPEN` |
| `CLPUT <id> <status>` | `PUT <id>` is done: 0 = unpacked; 254 = no such archive or a bad name; else tar's status |
| `CLFILE <dir> <name> p\|t <base64>` | the watched file as `WATCH` found it, or after it was written and closed or a file was moved onto it: its whole content (empty payload: an empty file); `-` instead of the content if it is over 200 000 bytes (always with `t`). The tag says where the content came from: `p` if it is exactly what the last successful `PUT` wrote to that file (same size and fingerprint, see `PUT`), `t` otherwise (changed in the guest, or a file no `PUT` wrote, or whose record was dropped). Sending `t` drops the file's record: the page has been told the file moved on from its write, and may have taken that change without writing. A text the guest writes that equals the last `PUT`'s is `p` while no change was reported since (the file is then the page's write), and `t` after one (vi's undo or `cp` putting back the page's write after the page took a change). Writes by `PUT` are reported too, always after their `CLPUT` (the watch waits while a `PUT` runs). |
| `CLFG 1 <name>`, `CLFG 0` | a program other than the shell (the name of its process group's leader, e.g. `vi`, or, when that has ended, of one still running, e.g. `less` in `ls \| less`) is or is no longer in the terminal's foreground; polled every 500 ms, sent on change |

Order and flow (clmux is one `poll` loop, commands are handled in order):

- A job is never interleaved with anything else: between `CLPAUSE 1`
  and `CLPAUSE 0` the only frames are `CLBEGIN`/`CLEND` with the job's
  output between them. While a job runs, clmux does not read the shell's
  terminal or the file watch (their output stays in kernel buffers, and
  the shell is stopped anyway) and holds every command except `TIN` and
  `TSIZE` (`PING`, `RUN`, `TOPEN`, `PUT`, `WATCH`); after `CLPAUSE 0` the
  held output follows and the held commands run, in the order they came.
  `PUT` is handled the same way while its tar runs, except that the shell's
  terminal is still read and no `CLPAUSE` is sent: the learner's programs
  are stopped, and the watch waits, so the `CLFILE` of what a `PUT`
  wrote comes after its `CLPUT`, tagged against its fingerprints. A
  change queued before the `PUT`, or written into the watched file by a
  writer that has not closed it, is reported before tar starts; one the
  pause holds back lands after tar, and is reported after `CLPUT` as `t`;
  the end of a shell session that exited meanwhile (its SIGHUP and
  SIGCONT, and `CLTEXIT`) waits for `CLPUT` too, as for a job.
  What a writer holding the file open writes after the `PUT` goes into
  the file tar replaced, and is not reported.
- Console output goes through one queue. clmux stops reading the
  shell's terminal (and the job's) while more than 256 KiB wait in it,
  so a flooding program (`yes`, `cat` of a big file) is slowed to what
  the console carries instead of filling memory; `PING` and job frames
  wait at most behind those 256 KiB, and nothing of a job is dropped.
  Input that the shell's program does not read is dropped above 64 KiB.
- Processes the learner had already stopped (Ctrl-Z) stay stopped after
  a job. `CLPAUSE` is stopped parents first, so the shell never sees its
  foreground program stop.

`clmux --test` runs the same loop on any terminal as the current user
(home folder `$CLMUX_HOME`, job script `$CLMUX_RUN_JOB`, `PUT` archives
from `$CLMUX_TMP`; the processes paused are those of the shell's
session): `python3 tools/test_clmux.py` drives it that way on the host.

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
await vm.boot();               // resolves at CLREADY (after CLVERSION 2); rejects once
                               // TinyEMU gives up on a file (network errors: four tries)
const out = await vm.runJob({ files: {'name': Uint8Array|string, ...}, timeoutSeconds });
// out = { status: <number>, output: '<text between CLBEGIN and CLEND, \r stripped>',
//         timedOut: status === 137, crashed: <bool>, truncated: <bool>,
//         filesMissing: <bool>, durationMs }
// crashed jobs have status -1 and the output that arrived; output is cut
// after 4 Mi characters (truncated: true). filesMissing: TinyEMU gave up on
// a file of Linux during the job, perhaps one it had no use for (the
// guest reads ahead). runJob rejects only if Linux cannot boot at all.
await vm.reboot();             // fresh machine (after a crash or a hung guest)
vm.terminal(onData)            // raw console text, for a debugging view
vm.generation                  // bumped by every boot and reboot (read-only)

// The learner's terminal and files (clmux; see "The console protocol"):
vm.onShellOutput = (bytes) => {};          // CLTOUT, decoded (Uint8Array)
vm.onShellExit = () => {};                 // CLTEXIT (none while a TOPEN is pending),
                                           // or clmux restarted under the shell
vm.onFileChanged = ({dir, name, data, fromPage}) => {};  // CLFILE; data null: over 200 000 bytes;
                                           // fromPage: tagged p
vm.onForeground = ({busy, name}) => {};    // CLFG (name '' when not busy)
vm.onPause = (paused) => {};               // CLPAUSE around every job
vm.onRebooted = () => {};                  // after the CLREADY of every boot but the first
vm.onUnread = () => {};                    // a guest file didn't download, for a program in the
                                           // terminal, which got an I/O error (a job's result
                                           // says so itself)
vm.onDownloading = (active) => {};         // Linux waits for guest files, or no longer does
await vm.openShell(dir, {cols, rows});     // TSIZE + TOPEN; resolves on CLTOPEN, rejects
                                           // (err.timedOut) after 30 s without one, not
                                           // counting a job or PUT in flight
vm.shellInput(data);                       // TIN lines of at most 3072 raw bytes; while
                                           // a TOPEN is pending, kept for the new shell
vm.resizeShell(cols, rows);                // TSIZE
await vm.watchFile(dir, name);             // WATCH (the file comes at once, then changes);
                                           // resolves when clmux runs it: at once, or
                                           // when the job or PUT in flight ends
const status = await vm.putFiles(dir, {'name': Uint8Array|string}, {onEnd});
// tar imported as /tmp/put-<id>.tar, then PUT <id> <dir>; resolves with
// the CLPUT status (-1: no answer in 30 s, or the machine went away).
// onEnd(status), optional, comes as the PUT ends, before any later frame
// is handled (the promise resolves later): the file sync sees the PUT's
// end and the reports in the guest's order.
// Queued with runJob, so a PUT never overlaps a job.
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
guest's run-job itself kills every `student` process after each job and
deletes what the job left in /tmp, /var/tmp, /dev/shm and /home/student.
The worker boots the kernel with `noirqdebug`, so a job that prints
without end cannot make the kernel disable the console interrupt, and
with `codeladder.epoch=<seconds since 1970>`, the page's time at each
boot, from which the guest sets its clock.

Between `TOPEN` and `CLTOPEN` the previous shell session lives on (clmux
ends it when it runs `TOPEN`, which may wait behind a job): `LinuxVM`
drops `CLTOUT` while a `TOPEN` is pending and keeps `shellInput` for the
new shell, sending it on `CLTOPEN`. Both happen as the frames are parsed,
so the new shell's first output, often in the same chunk as `CLTOPEN`, is
kept.

Deploys: the worker requests every guest file with `?v=<linux hash>`, and
the site names the Linux that a file is from in `X-CodeLadder-Linux`
(`public/_headers`; `tools/build.mjs` fills in the hash). If the service
worker already serves a different Linux build, or the site answers from
one, it keeps nothing and answers 409 with `X-CodeLadder-Stale-Linux`.
(`tinyemu.js` is asked for without `?v=`, since `import()` can't read a
409: it comes from whatever build the site has, and the next file gets
the 409.) Without a service worker the VM worker looks at the site's
header itself. `LinuxVM` then restarts the machine on
the current build and re-runs the job, so one machine never mixes files
of two builds (the root filesystem's file names are sequential ids). A
page of the new build may still be answered by the old service worker,
which stays while it is busy: it fills its cache (ten seconds and more),
or passes on the C assistant over a slow line. Then that restart waits
until the new one is in control, and asks the old one again every 30
seconds. A guest whose clmux sends no `CLVERSION 2` before `CLREADY` (an
older Linux, from a service worker that has not taken the new build yet)
is handled the same way. If Linux is refused again within a minute, and
there was no newer service worker to wait for the time before, the
machine stops with "the site was updated while Linux was running: reload
the page".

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
  error?,             // why there are no results: Linux failed, a file the compiler needs
                      // did not download, or the compiler was not done in time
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

- The look (spec: `docs/superpowers/specs/2026-12-22-boundary-redesign-design.md`):
  the page is drawn as the two sides of a system call. Your side (light)
  holds what the learner reads and writes; Linux's side (petrol) holds
  what Linux runs, offers or says (calls, commands, results, the
  terminal); one yellow line, the boundary, runs between them, and yellow
  otherwise marks the screen's main action and the current place. Every
  color but the logo's is a custom property in `src/styles/tokens.css`,
  light and dark following the system. Components use generic names
  (`--ground`, `--ink`, `--muted`, `--link`, `--ok`, ...), which the
  `.kernel` class remaps to petrol values, so the same markup works on
  both sides; `test/ui-tokens.test.js` checks every text color against the
  grounds of its side in both themes (4.5:1, 3:1 for scroll bars and
  focus). Type is Atkinson Hyperlegible Next for text and Atkinson
  Hyperlegible Mono for code and the terminal, self-hosted (the CSP allows
  only same-origin fonts) and preloaded: lessons 18px, the workbench 16px,
  code 15px, the terminal 14px, nothing smaller. Square corners but 4px on
  buttons and inputs; a shadow only on the dialog and tooltips. In print,
  where browsers leave out backgrounds, `.kernel` takes your side's
  colors.
- Header: one 52px bar. Home, Work locally and About show the mark and
  "CodeLadder", then Lessons, Work locally and About; on home that part is
  petrol, over Linux's column. An exercise page fills the header's slot
  instead (below). Work locally, About and the not-found page are one
  reading column on your side, their commands on petrol (`src/ui/pages.js`).
- Logo: a penguin (Linux's mascot) with a ladder for a belly, on a yellow
  tile. `public/logo.svg` is the drawing. `index.html` and
  `public/404.html` hold the same three paths, 32px in the header (28px on
  home's narrowest widths), in the same colors in both themes.
  `public/icon.svg` is a simpler drawing on a 16-unit grid, sharp in a
  browser tab at 16 and 32px. `icon.png` (32px) and `apple-touch-icon.png`
  (180px) are `icon.svg` and `logo.svg` as PNGs: draw them again when those
  change. A new drawing for the tab needs new file names too: Chrome keeps
  the icon it has under a name for a week. `test/logo.test.js` compares the
  copies; of a PNG it sees only the size and the tile's color.
- Hash router: `#/` (the lessons), `#/ex/<slug>/<step>` with step `learn`,
  `example` or `exercise`, `#/about`, `#/local` (how to work locally).
  `#/ex/<slug>`, which every link to a lesson uses, opens Learn, and the
  address is rewritten to name it; a reload, Back and an address that names
  a step open that step. A step change keeps the page (editor,
  terminal and file sync), and so does `#/` from home's other address, no
  hash at all; leaving home or an exercise while a program other than a
  pager (`less`, `more`, `man`) runs in the terminal's foreground asks "vi
  is still running in the terminal; leave anyway?", and a cancel puts the
  previous address back. A link opens a
  page or step at its top; Back, Forward and a reload return to where the
  reader was, the focus on the link they left by (`places` in
  `src/main.js`, kept for the tab in `sessionStorage` key
  `codeladder:places`, with the number of the entry shown last: Chrome
  gives a tab it dropped in the background back without its entry's
  `history.state`).
- Home (`src/ui/home.js`): a hero with the main button and, on Linux's
  side, a real shell, then each lesson as one link across both sides, the
  calls it uses on Linux's side. Which lesson is current (the first not
  passed), the button's text, the state in words and which calls a row
  shows (all if they fit whole, else those that fit and "and more") are in
  `src/ui/lessons.js`,
  tested without a DOM. A change of status in another tab redraws the
  title's side and the list, keeps focus on the same row, and leaves the
  terminal alone.
- Home's shell (`src/ui/home-shell.js`): the terminal panel below, in
  `/home/learner/demo`, which has the demo program of a real lesson
  (written once per boot of Linux), and three commands from that lesson's
  README and `man 2 read`, with Run buttons (`src/ui/run-buttons.js`, as in
  the lessons). None of the four counts as using the terminal (see
  "Leaving"); typing does. Under 48rem, where the prompt alone would fill a
  line, Linux's side
  is empty and Linux is neither downloaded nor started: it starts when the
  terminal first has a size.
- Exercise page (`src/ui/exercise.js`), in three steps, from the build's
  `<section data-step>` parts of README.html. The header's slot holds
  the lesson's number and title, the steps (Learn, Example, Exercise)
  and "All lessons"; the title and hook head the lesson column of every
  step. Words and small rules (the lesson's name, section ids and "On
  this page", the C assistant's short status, the link after a pass,
  when and how far a run scrolls) are in `src/ui/exercise-text.js`, tested without a
  DOM. From 1100 px, Learn and Example are two sides like home: Learn's
  prose on your side, "On this page" and each call diagram on Linux's
  side (a call floats out of the prose, level with the last line of the
  paragraph that introduces it, so the DOM keeps the README's order;
  `src/styles/exercise.css`), and Example's terminal filling Linux's
  column, sticky. Flow diagrams, code and console blocks stay in the
  prose; calls and console blocks are petrol wherever they stand (the
  page gives them the `.kernel` class). Narrower, the steps are one
  column, their text no wider than on two sides, and a call stands in the
  text where the README has it. Exercise, from 1100 x 600, fills the window: the task
  column (the rest of the lesson, "Work locally" and a "Keyboard and
  terminal" note), the file tabs with Vim keys, the C assistant and
  Reset, the editor, the yellow boundary with Run tests (Ctrl/Cmd+Enter)
  on it, then the results and the terminal on petrol. There the boundary
  is a splitter (`role="separator"`, its value Linux's share of the
  height under the tabs, in percent; `src/ui/splitter.js`, its rules in
  `src/ui/boundary.js`, tested without a DOM): drag it with a mouse,
  finger or pen, or focus it and press Up or Down (2%), Page Up or Page
  Down (10%), Home (Linux's least) or End (Linux's most). Enter, and the
  button beside Run tests, toggle between the size the learner had and
  Linux's most, for a long result or vi; a double click goes back to the
  default (40%). The editor keeps six lines and Linux's side 8.5rem: the
  heads, the keys note and what rows of the terminal fit. The share is
  kept in `localStorage` key `codeladder:boundary` (a bad value or
  blocked storage gives the default). Smaller, the parts stack in that
  order and the page scrolls; "Go to the editor" after the task, and "Go
  to the terminal" after the demo's first commands, scroll there and move
  focus. A run whose outcome is off screen scrolls it into view, and in
  the workbench the results scroll as far as the first failure's reason
  or compiler error needs. Learn never waits for Linux: Linux boots and the folder
  is written while it is read. One terminal panel per visit moves
  between Example and Exercise (same shell). On Example and Exercise
  every `$ ` line of a console block has a Run button that types the
  command at the prompt, after Ctrl-E and Ctrl-U, which clear a
  half-typed line (`commandKeys` in `src/ui/shell-text.js`; queued until
  the shell runs). The buttons are disabled when Linux cannot run here,
  and once a program other than the shell or a pager has been in the
  terminal's foreground for over a second (their title says so): the
  command's keys would
  go to that program, vi's buffer for one. A click before that waits for
  the prompt. Every `man 2 open` in the Exercise step is a button too: it
  opens that page in the terminal, and where the parts stack it scrolls
  there. The results' head shows the Linux VM
  state ("Linux: booting... 2.1 s", "Linux: ready"). Results: the
  outcome first (in the head, in place of the title "Results"; from the
  second run on it says how many more or fewer tests pass than last time),
  after a clean pass the lesson's own line about what was built (`built`
  in its config.json), then compile diagnostics with hints (click jumps to the
  line), per-test status (failing first) with failure details
  (expected/actual, errno names), fd-leak/zombie warnings with
  explanations, crash signals and timeouts explained, and mentor lint
  findings; after a pass, the next lesson.
- Terminal panel (`src/ui/shell.js`, xterm.js and its fit addon,
  bundled; xterm's stylesheet is part of `styles.css`): the clmux shell,
  as `learner` in `/home/learner/<slug>`, opened once Linux is ready
  with the panel's size (resizes follow, to the guest at most every
  100 ms while the boundary is dragged: `lastWithin` in
  `src/ui/shell-text.js`). Every byte xterm.js sends goes to the shell,
  including its answers to busybox's cursor-position query. The panel is
  Linux's side itself, with no frame: Atkinson Hyperlegible Mono at
  14px, its colors (the 16 ANSI colors, each but black at 4.5:1 on
  petrol, tested with the other tokens) read from
  `src/styles/tokens.css` (`src/ui/terminal-theme.js`) and read again
  when the system theme changes. xterm.js measures its font once, when
  it opens, so it waits up to 1 s for the webfont, else opens with the
  fallback fonts and measures again when the webfont comes. The header
  shows "Terminal", the status (on Exercise only to screen readers: the
  results' head shows it), and Restart Linux (asks in a page dialog,
  then reboots); on Example the line "Files you make in the terminal
  live only in this tab: ..." is under it, on Exercise it is in
  "Keyboard and terminal", and on home the terminal's own first lines
  say it. The cursor shows from the start, an outline until the terminal
  has focus (xterm.js would draw none before that). After `exit` the
  panel offers a new shell on Enter; after any reboot it opens a new
  one. If Linux cannot start (the first time, or again after a reboot),
  or does not answer the request for a shell (`openShell` times out), the
  panel says so and tries again on Enter.
  What is typed before the shell's first prompt waits for it, and so
  does a command clicked while another runs; clicked commands are typed
  one per prompt, in order with what was typed, and not over a line
  begun after the click: they wait for its Enter (`createPromptInput`; a
  key that types nothing, such as Page Down, begins no line, and neither
  does what is typed into an open page). Sent sooner, the tty would echo
  them once by itself. Restart Linux forgets the commands that waited for
  the old shell and puts the focus in the terminal. Notes and
  transcripts (`src/ui/shell-text.js`, `src/ui/transcript.js`) go above
  the prompt only while no program owns the screen (the shell redraws
  its line on a size change, so the panel sends one; it finds the prompt's
  row by its text, `hasPrompt()`), and before the
  shell opens they are written at once, its prompt after them. Both break
  between words at the terminal's width (on a lesson in windows from
  1100 px a tenth sooner, for Example's narrower terminal), so a note also
  waits until it is on the page. Both are in bright black, which the theme makes the
  muted text of Linux's side (not SGR 2, dim, which would halve the
  contrast). While a test job pauses the learner's programs a line under
  the terminal says so, in the place of the keys note: the terminal keeps
  its height, which a page that opens as the run ends might otherwise get
  wrong. Tab goes to the shell; Esc and then Tab moves
  focus out (a note under the terminal says so), and so does a Tab right
  after the one that brought focus in: who tabs through the page passes
  the terminal. Esc itself reaches the shell only while a program (vi,
  less) runs: at busybox's prompt a lone ESC would make it throw away
  the next burst of input as an unknown key sequence.
  A page open in `less` (`man`) is only for reading, so it holds nothing
  up: a clicked command closes it first (`isPager`, `CLOSE_PAGER`),
  leaving the lesson doesn't ask, and its keys don't count as using the
  terminal. While a program has the whole screen, the wheel and a finger
  send it arrow keys, one for each row they pass (xterm.js sends one per
  turn of the wheel and knows no touch), until a key is pressed: the rest
  of a trackpad's flick would otherwise go on at the prompt, after `q`, and
  bring back old commands (`createWheelTurns`). A click with a finger leaves
  the focus where it is, or the phone's keyboard would cover the page. With
  text selected, Ctrl+C copies it, once: the next one is the program's
  again (on a Mac ⌘C copies). While Linux waits over 0.7 s for its files,
  as before the first `man` or `gcc`, the status says "Loading files…", and
  so does the one above the results (`loadingFiles` in the state of
  `src/ui/vm.js`); if one doesn't come, a note in the terminal says why the
  program failed (`UNREAD_NOTE`).
- Run tests in the exercise step prints a `make test`-style transcript in
  the terminal (`src/ui/transcript.js`): the lines `make test` would have
  printed for the same run (compiler messages, each test's `RUN`/`OK`/
  `FAILED` lines with what it printed, the failure reports, the hints after
  an early exit and the fd-leak/zombie/child/memory warnings, the
  summary), built from the job's result, or the results panel's sentence
  when Linux could not run them. Run tests itself runs a job (see
  "Running a job"), not `make test` in the terminal: the job's result is
  what the progress record and the results panel show, and the learner's
  programs are paused while it runs.
- Leaving: once the terminal was used (typed into, or a file changed in
  the guest), leaving the tab asks the browser to confirm: the
  controller's `markUsed()` adds the `beforeunload` listener for the
  tab's life, since the guest's files outlive any one exercise page. The
  controller (`src/ui/vm.js`, `on(event, fn)`) passes the VM's shell and
  file events to every listener.
- Exercise folder and file sync (`src/ui/sync.js`): before every new shell
  the page (`folderPreparer`, the panel's `prepare()`) writes
  `/home/learner/<slug>/` (the demos, the solution from the
  editor, header, tests, `ladder.h`, `Makefile`, extra files) with one
  `PUT`, once per boot of Linux (`vm.generation`) per exercise, so a later
  visit keeps the learner's files; a failed write prints a note and is
  tried again with the next shell. A write that failed after it may have
  written (any status but 254 and 127) is tried again without the
  solution, unless the same page has watched it since, and a later visit
  counts as a revisit (below): the guest's solution may be newer than the
  editor's (changed from another exercise's terminal, or the failed write
  ran later), so the file sync decides from the watch's report. Then it sends `WATCH <slug> <solution>`
  every time (a restart of clmux or Linux forgets it), unless the page was
  closed while the folder was written: that late `WATCH` would take the
  watch from the page now open. An editor change is written to the guest
  500 ms after typing stops. Each `CLFILE` carries clmux's tag: `p` (the
  file is the page's last write there, and no change was reported since)
  never counts as a change; `t` does, unless its text is what the page
  knows the guest has (clmux forgets a write 128 files later). The page
  keeps, per machine, boot and file and past the page, the text the guest
  has as far as it knows: that of the last write that ended with status 0
  (in the guest's order, whichever page made it, even one closed since),
  or of the last report. A write that ends with 254 or 127 wrote nothing
  and changes nothing of this. One that ends with another status (the page
  stopped waiting, or tar failed after writing the file) may still be in
  the guest, untagged: until the next report or write that ends well, a
  `t` of its text is the page's write, and a `t` of the text known before
  is a change (the guest may have run the write later). On a `t`
  change, the editor takes the text (saved like typing) if it holds what
  the guest had and has no write waiting; otherwise both sides changed,
  and the editor's text is written back with the conflict notice. On a
  `p` report, an editor text that differs (typed meanwhile, or saved by
  another tab) is written, silently, unless a write is already waiting. A
  revisit (the folder was written in this boot, or a write of it failed
  after it may have written) writes nothing before the
  `CLFILE` that `WATCH` sends first, so a change made meanwhile (vi on
  `../<slug>/...` from another exercise's terminal) is taken, and another
  tab's text is written silently or with the conflict notice by the rules
  above; with no `CLFILE` within 2 s (no file), the editor's text is
  written if it differs, or if a write failed since. The 2 s count from
  when clmux runs the page's `WATCH` (`folderPreparer` passes
  `watchFile`'s promise to the sync's `watching`), not from the page's
  opening: the `WATCH` goes out after the folder write, which may queue
  behind a job, and clmux runs it after the job or `PUT` in flight. A
  write made before the report would still be pending when the report
  comes, so a change made meanwhile would be written over with the
  conflict notice instead of taken. Accepted: when the page gives up on a
  `PUT` (`-1` after its time limit) that clmux is still running, the
  page counts the `WATCH` as run at once; if a write failed since, the
  2 s can then end before the report, and a change made meanwhile gets
  the conflict notice instead of being taken (a guest stuck over 30 s). After a reboot the terminal says "Linux was
  restarted. Programs stopped and files you made in the terminal are gone,
  but your solution is back in its folder." (on home, only as far as
  "gone"). A file over 200 000 bytes or not UTF-8
  text leaves the editor alone, with a notice. When a change in the guest replaces the
  editor's text, a note in the terminal and the page's live region say
  "<solution> was updated from the terminal (Ctrl+Z in the editor undoes
  it)." (⌘Z on a Mac; the replacement is one undoable editor change). The
  terminal shows a note held while a program such as vi runs once, however
  often it came. Shell output reaches the terminal only while its panel
  opens or has its own shell, so the previous page's session cannot print
  into it while the folder is written. The first change in the guest per visit
  calls `markUsed()` and prints the header's line once. Reset writes the
  stub to the guest at once. A terminal save closed before or after a
  `PUT` is reported: clmux stops the learner's programs while tar runs and
  reports a change already queued, or the file as an unclosed writer left
  it, before tar starts (see `PUT`), so the save comes back `t` and the
  rules above decide. Not reported: a write through a descriptor opened
  before the `PUT` and written after it (`cat > file` typed on, `exec
  3>file`, a save stopped mid-write); tar replaced the file, so it lands
  in the old one. What that writer wrote before the `PUT` is reported,
  so the page was told of the change (with the conflict notice, as its
  own write is pending). One ordering is known and accepted:
  a terminal save made while a job runs when the page is left before the
  job ends (the new `WATCH` replaces the old watch with its event unread,
  and the closed page's queued write then runs). The page's write then
  replaces a change it was never told about. Two orderings that would do
  the same are handled: a shell that exits just before a `PUT` is hung up
  after it, so a program that ignores SIGHUP is not continued under tar;
  and a folder write that failed after it may have written is not
  repeated with the editor's solution on a later visit, which waits for
  the watch's report instead (see the folder above).
- Editor settings in the tab row above the editor, after the files, with
  Reset; kept in `localStorage` key
  `codeladder:editor` (`src/editor-settings.js`): "Vim keys"
  (`@replit/codemirror-vim`; `:w` runs the tests, `:format` formats,
  `gd`/`gr`/`K` go to a definition, list references, show documentation)
  and "C assistant" (on by default).
- "Work locally" box in the task column of the Exercise step, with a copy button:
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
  opened, or home in a window wide enough for its terminal; the first
  visit downloads ~5-15 MB lazily (kernel + the files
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
  file system and starts it. A few words beside the "C assistant"
  checkbox show the download's progress, the full text is their tooltip,
  and screen readers hear each step once (`assistStatus` in
  `src/ui/exercise-text.js`).
- clangd's threads share memory, so the page must be cross-origin
  isolated: `_headers` sends `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Without isolation (or
  without WebAssembly, workers or `DecompressionStream`) the editor works
  as before, and beside the checkbox it says "Unavailable", with the
  reason in the tooltip.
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
  `/work/.clangd` turns the check for unused includes off: the starting
  code has the headers a solution will need.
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
stale-while-revalidate for the app shell (fonts included) and
`/exercises/*` (every exercise is precached at install, so the site works
offline after the first visit). Of the 1,900 manual pages the background
fill takes only those the lessons name (`linuxFill` in `tools/build.mjs`
lists the guest's files for it); any other is cached when it is read.
With no network, opening one that isn't cached fails after two seconds
with an I/O error, and the terminal says to check the connection. One
that stalls is given up after ten: TinyEMU serves one file at a time, so
everything in Linux waits with it, a test run as well.
Cloudflare Pages redirects `/x.html` to `/x`, which it would
do to every exercise's `README.html`; the worker stores such a redirected
response as a plain copy under the name the page asks for (navigations
are never answered from a redirected response). What the browser has no
room to store is passed on all the same, and a kept file that is empty or
can't be read counts as not kept: Firefox stores those when the disk is
full, and reports no error. A new deploy is picked
up on the next page load after the new service worker installs. The worker
claims the open pages without waiting for the answers: Firefox asks every
worker of a page, the C assistant's idle threads don't answer, and until
`activate` is over (or a minute has passed) it holds the page's requests.

`public/404.html` makes Pages answer missing paths with a real 404.
Without it Pages treats the site as a single-page app and answers every
missing path with `index.html` and status 200, which the cache-first
rules above could store in place of a guest or clangd file. The app uses
hash routes, so it does not need that fallback.

## Build and licenses

For each exercise `tools/build.mjs` splits README.md at its `## Demo` and
`## Your turn` headings (`splitLesson`; headings inside code fences do not
count) into the title and hook, Learn, Example and Exercise, and renders
README.html as one `<section data-step>` per part. Every ```` ```c name.c ````
block becomes `dist/exercises/<slug>/demo/<name>`, and the download's
Makefile is written next to the files, so the page can put the whole
folder into the guest (see "Exercise folder and file sync").

`tools/build.mjs` is strict by default (Cloudflare Pages runs
`npm run build`): a missing exercise, mentor module, `src/vm/worker.js`,
`vendor/linux/` or `vendor/clangd/`, or a bundled npm package without a license file,
fails the build. `--allow-missing` makes a draft build that warns
instead. Besides the site it writes `dist/THIRD_PARTY_LICENSES.txt`, the
license texts of every npm package in the bundles and the stylesheet
(found through the metafiles of both esbuild builds; the stylesheet's
brings in xterm's rules and the two `@fontsource-variable` font
packages). The font files go to `dist/fonts/` under content-hashed names,
which `src/sw.js` gets as its `FONTS` list and `index.html` as the two
fonts it preloads; `_headers` lets browsers keep them for a year. The guest's licenses are `dist/linux/licenses/` and
`dist/linux/SOURCES.md`; clangd's are `dist/clangd/LICENSE.TXT` and
`dist/clangd/SOURCES.md`.

## Checks

- `python3 tools/check_exercises.py [--guest]`: reference solutions pass
  under host gcc with ASan/UBSan and without harness warnings, stubs
  build, and (with `--guest`) solutions pass in the real guest with tcc,
  every lesson's demo program compiles there with the guest's `gcc`, and
  the guest has `make` and the `learner` user.
- `python3 tools/test_clmux.py`: the guest's console multiplexer, built
  with the host's cc and driven on a pseudo-terminal in test mode.
- `npm test`: JS unit tests (`node --test`).
- `node tools/vm_smoke.mjs [--all]`: exercises in the browser's wasm
  Linux, headless in Node. `--shell` checks the terminal instead: the
  exercise folder, a shell in it, the guest's clock and `/dev/stdout`,
  click-to-run over a half-typed line, the manual (every page the lessons
  name), a demo compiled and run, `make test` twice (no clock skew, no
  second compile), the file sent on `WATCH`, an edit in `vi` reported as a
  file change, a change made while another file was watched, test jobs
  while a program runs and while the shell floods the console, and a
  reboot.
- `.github/workflows/ci.yml` runs `npm test`, `npm run build` (strict),
  the host checks, `python3 tools/test_clmux.py`, and
  `node tools/vm_smoke.mjs --all` and `--shell`.
