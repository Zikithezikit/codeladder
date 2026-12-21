# Design: Learn, Example, Exercise, with a Linux terminal

Date: 2026-12-21. Status: approved by the owner.

## Intent

The owner likes a lecture course ("Linux System Programming with C") that
teaches each topic in a fixed rhythm: explain the idea, show a small demo
program, compile it, run it, check it, and only then practice. CodeLadder's
lessons were just rewritten in that format (docs/EXERCISES.md, "README.md:
the lesson"), but the page still shows the whole lesson beside an editor,
and the learner never touches a real shell.

The site becomes "totally different": every exercise is three steps, in the
course's order, and every exercise has a live Linux shell:

1. **Learn**: the explanation and diagrams, on their own, easy to read.
2. **Example**: the demo program, with a terminal whose folder already holds
   it, so the learner types the lesson's commands and watches it compile and
   run on a real (emulated) Linux.
3. **Exercise**: the editor and the terminal side by side on the same
   files; the learner writes the solution and tests it, by button or by
   typing `make test`.

The why: practice should feel like the course, and learners should get used
to working in a shell on Linux, not only pressing a button.

## Goals

- Each exercise page has a step bar `① Learn ── ② Example ── ③ Exercise`;
  the lesson's sections are split across the steps automatically from the
  existing README (no lesson rewrite needed).
- An interactive shell (busybox `sh`, with busybox `vi`) runs in the
  in-browser Linux, shown with a real terminal emulator on the Example and
  Exercise steps.
- The shell starts in a folder for the exercise that holds the demo
  program(s) and the exercise's files (solution, header, tests, `ladder.h`,
  `Makefile`, extra files).
- `gcc` and `make` exist in the guest, so the lesson's commands
  (`gcc -Wall -Wextra -o upper upper.c`) and `make test` work as written.
- The editor and the guest folder hold the same solution file: edits in the
  editor reach the guest, edits made with `vi` reach the editor.
- "Run tests" keeps working exactly as reliably as today (isolated job,
  time limits, watchdog, results panel), and also shows a `make test`-style
  transcript in the terminal so the button and the typed command feel the
  same.

## Non-goals (for now)

- bash, nano or other editors in the guest (the owner: "sh and vi is fine
  for now").
- Files that survive a page reload (the guest's home is in memory; the
  solution itself is still saved by the site's existing progress storage).
- Networking beyond loopback, several terminals at once, debuggers.
- Rewriting lesson content. The README format stays as it is.

## Anti-goals (a failure even if it works)

- The test button becomes less reliable, or a test run kills, hangs or
  corrupts the learner's shell (or the reverse).
- The learner loses code: an editor edit and a `vi` edit silently
  overwriting each other's newer work, or the editor showing stale text.
- Reading the Learn step waits on Linux: Learn must render at once; Linux
  boots in the background.
- Demos that do not compile or run in the guest, so the Example step
  contradicts the lesson.

## Constraints (how things work today)

- The guest: TinyEMU riscv64 in a Web Worker, Linux 4.15, Alpine musl,
  busybox, TinyCC (`tcc`, also `cc`), one virtio console (`hvc0`). The root
  filesystem is 9p-over-HTTP served by the page; the page can put files into
  the guest only with `fs_import_file` (into `/tmp`).
- The console is the only channel between page and guest, and today it
  belongs to `/etc/codeladder/agent` (a busybox sh script) speaking a line
  protocol: `RUN <id> <timeout>`, `PING <id>`, replies framed with RS
  (0x1E): `CLREADY`, `CLPONG`, `CLBEGIN`/`CLEND` (docs/ARCHITECTURE.md,
  "Running a job"). The current "Console" toggle only shows this traffic,
  read-only.
- Jobs run as `student` (uid 1000) under `ulimit -u 64 -v 262144 -f 16384`
  and a wall-clock limit; afterwards the agent kills every `student`
  process and deletes what `student` left in /tmp, /var/tmp, /dev/shm and
  /home/student. Tests depend on these limits (RLIMIT_NPROC tests, file size
  limits).
- Nothing in the riscv64 tree is executed when the image is built
  (image/assemble_rootfs.sh runs in an x86_64 Alpine container).
- Lessons' console sessions were recorded with glibc/gcc on a normal Linux;
  in the guest, error wording and PIDs may differ.
- The page is cross-origin isolated (COOP/COEP), works offline through the
  service worker, and has a strict CSP (`script-src 'self'`).

## Approaches considered

1. **Multiplexer in the guest (chosen).** A small static C program replaces
   the agent's console loop. It keeps the existing job protocol and adds an
   interactive shell on a pseudo-terminal, file transfer and file-change
   reports, all multiplexed over the one console with framed lines. Jobs
   stay isolated (own user, own folder, own limits), so the test button is
   as reliable as before. Cost: a new guest program and a protocol to
   maintain.
2. **Give the console to the shell and run jobs by typing into it.** No new
   guest program, but jobs would run inside the learner's shell (their
   environment, their half-typed command line, their limits), results would
   have to be scraped from terminal output, and the watchdog and cleanup
   lose their footing. Works against the anti-goal on reliability.
3. **A second device for the shell (another virtio console or a network
   link).** Cleanest separation, but TinyEMU's web build exposes one
   console and no network backend; patching the emulator is far more work
   and risk than a guest program.

## The design

### The page

- Route: `#/ex/<slug>/<step>` with step `learn`, `example` or `exercise`.
  `#/ex/<slug>` opens the step last visited for that exercise (remembered
  per exercise in local storage), or `learn` on a first visit. Old links
  keep working.
- Step bar at the top of the exercise page, with the exercise title; each
  step also ends with a "Next: Example →" / "Next: Exercise →" button.
- **Learn**: one wide reading column: title, hook, "In this lesson" and the
  concept sections before `## Demo`.
- **Example**: two columns on wide screens: left, the `## Demo` section and
  any sections after it up to `## Your turn`; right, the terminal. Narrow
  screens: the terminal below the text.
- **Exercise**: left, `## Your turn`, `## Things to know`, `## Summary`,
  `## Useful man pages`; right, the editor (as today: tabs, vim mode, the C
  assistant) with the toolbar and results panel, and the terminal under
  the editor. Narrow screens: stacked.
- In console blocks shown on the Example and Exercise steps, every `$ `
  command line gets a small button that types the command into the terminal
  and runs it (the learner sees it typed at the prompt).
- The terminal panel has a header with the status (Starting Linux… /
  ready), and a "Restart Linux" button (reboot the VM, a fresh shell).
- Linux starts booting when any exercise page opens (as today), so it is
  usually ready by the time the learner reaches Example. Learn never waits.
- The existing raw "Console" view is removed: the real terminal replaces it.
- Terminal emulator: xterm.js (MIT) with its fit addon, bundled by esbuild;
  credited on the About page and in THIRD_PARTY_LICENSES.

### Splitting the lesson

The build renders each README into HTML as today and splits it by its `##`
headings: Learn = everything before the first `## Demo` heading; Example =
from `## Demo` up to `## Your turn`; Exercise = from `## Your turn` to the
end. The title and hook show on every step's header. The download README is
unchanged. `tools/check_exercises.py` already enforces the heading order.

### The guest

- **Users:** the terminal runs as a new user `learner` (uid 1001, home
  `/home/learner`), prompt `learner@codeladder:~/copy-file$`. Jobs keep
  running as `student` with today's limits and cleanup, so killing
  `student` processes after a job never touches the shell, and the shell's
  processes do not count against a test's `RLIMIT_NPROC`. The interactive
  shell gets the same `ulimit` values as jobs, set in its profile.
- **Exercise folder:** `/home/learner/<slug>/` holds the Example step's demo
  programs (every ` ```c name.c ` block of the lesson) and the exercise's
  files: the solution as last saved, the header, the tests, `ladder.h`, the
  same `Makefile` the download has, and extra files. It is written when the
  exercise page opens, if it does not exist yet in this tab's Linux; a
  later visit keeps the learner's files.
- **Shell session:** opening an exercise starts a fresh login shell in its
  folder (the previous exercise's session is ended). Ctrl-C, line editing
  and `vi` work because the shell runs on a pseudo-terminal sized to the
  terminal panel.
- **Tools:** add Alpine's `make` package. Add `/usr/bin/gcc`, a small
  wrapper that runs `tcc`, accepting the flags the lessons and the Makefile
  use (`-std=gnu11`, `-Wall`, `-Wextra`, `-g`, `-O2`, `-pthread`, `-o`) and
  dropping or rejecting with a clear message the ones TinyCC cannot honor
  (for example `-fsanitize=...`: `make sanitize` says it needs gcc on a real
  machine). busybox already provides `sh` and `vi`.
- **The multiplexer (`clmux`):** a static C program, cross-compiled at image
  build time against the guest's musl (the builder picks the toolchain; the
  build must stay reproducible and need only Docker, like the rest of
  image/build.sh). It runs on `hvc0` from inittab instead of the agent
  script and owns the console. It:
  - keeps `RUN` and `PING` with today's exact semantics and replies (it may
    run the existing job logic as a script; job output framing is
    unchanged);
  - runs the shell on a pseudo-terminal and relays its input and output;
  - unpacks files the page imported into `/tmp` into the learner's folder,
    owned by `learner`;
  - watches the exercise folder (inotify) and reports when the solution
    file changes on the guest side, with its contents;
  - handles terminal resizes.
  Console traffic in both directions is line-framed so the terminal's raw
  bytes can never be mistaken for protocol: the builder designs the exact
  encoding (for example base64 payloads in RS-framed lines) and documents
  it in docs/ARCHITECTURE.md next to the job protocol.

### Files between editor and guest

- The editor is where the solution is saved (the site's existing progress
  storage); the guest copy follows it. An editor change is written to the
  guest about half a second after typing stops.
- A change made in the guest (with `vi`, `cp`, a redirect) is reported to
  the page; the editor takes it if the editor has no newer unsynced edit,
  and the change is saved like a typed one. If both changed since the last
  sync, the editor keeps its text, writes it to the guest, and shows a short
  notice that the file was changed in the terminal and replaced. The header
  and tests stay read-only in the editor; if the learner edits them in the
  guest, only their guest copy changes, and the test button always uses
  the original files.
- "Reset" in the editor resets the editor and the guest copy.

### Running tests

- The button works as today: the page sends the current editor files to an
  isolated job (`RUN`, as `student`, fresh `/work/job`, same limits,
  watchdog and self-healing) and shows the results panel.
- In addition it prints a transcript into the terminal, set apart from the
  shell's own output (for example dim text), that looks like typing
  `make test`: the command, compiler errors if any, one line per test with
  pass or fail and the failure message, and the summary line, mirroring the
  harness's human output. The page builds this transcript from the job's
  machine-format results; it does not type into the learner's shell.
- Typing `make test` in the terminal builds and runs the tests in the
  learner's folder with the real human-format output. It does not update
  progress; only the button does. The Exercise step says so in one line
  under the toolbar.

### Lessons and checks

- `tools/check_exercises.py --guest` also compiles every lesson demo program
  in the guest with the new `gcc` wrapper, so every Example step can run its
  demo. Lessons whose demo needs a change for TinyCC/musl are fixed.
- docs/EXERCISES.md gains a line: demos must compile in the guest too;
  console output in lessons is from a normal Linux and may differ slightly
  in the browser.
- `tools/vm_smoke.mjs` (or a new smoke test) drives a real boot: open a
  shell, run a command, compile and run a demo, write a file from the page
  and see it in the guest, change a file in the guest and see the report,
  and run a test job while the shell is busy.

### When Linux restarts

The page still reboots the VM when it must: the job watchdog, the
self-healing after a wedged job, runaway output, a stale Linux build, and
the "Restart Linux" button. Keeping the test button reliable wins over
keeping the shell alive through those rare events. After a reboot the
terminal says, in one line, that Linux was restarted, and the exercise
folder is written again: the solution from the editor, the demo and
exercise files from the site. Other files the learner made in the guest
(built programs, scratch files, edited copies of the header or tests) are
gone, and the line says so.

The learner is warned before anything throws terminal work away (the
owner asked for this explicitly):

- **Leaving the site** (closing the tab, reloading, typing another
  address): once the learner has used the terminal (typed into it, or
  changed a file in the guest), the page asks the browser to confirm
  ("Leave site?"). Browsers show their own fixed wording in that dialog and
  do not allow a custom message, so the side effects are explained on the
  page itself: the terminal header carries one line, "Files you make in the
  terminal live only in this tab: closing or reloading the page clears
  them. Your solution in the editor is saved." The same text is shown, once
  per exercise, the first time the learner changes a file in the guest.
- **Restart Linux** (the button) asks first, in the page's own dialog, and
  says what happens: the running programs stop, files made in the terminal
  are deleted, the solution is kept and written back.
- **An automatic restart** (watchdog, self-healing, stale build) cannot ask;
  the terminal explains afterwards what was lost and that the solution was
  restored.

Leaving an exercise ends its shell session. If a program is running in the
foreground of that session (`vi`, a demo waiting for input), the page asks
before leaving ("vi is still running in the terminal; leave anyway?").
`clmux` tells the page whether the shell has a foreground program.

### The learner's processes during a test run

While a button job runs, `clmux` pauses every `learner` process (SIGSTOP)
and resumes them (SIGCONT) when the job ends, so a background demo, a loop
or a typed `make test` cannot slow the job into a timeout. The terminal
shows one dim line while paused ("terminal paused while the tests run").
Jobs take a few seconds, so the pause is short.

### Where the test transcript goes

The transcript is printed above the prompt only when the shell is idle at
its prompt; afterwards the prompt and any half-typed command are shown
again (for example by making the shell redraw its line). When a program is
running in the foreground (`vi`, a demo), nothing is printed into the
terminal; the results panel shows the run as always.

### Lesson commands in the guest

No extra packages beyond `make` (and the `gcc` wrapper). Every `$ ` command
in a lesson must run in the guest. Where a lesson uses a tool the guest
lacks or that busybox implements differently (`ss`, `ps --ppid`,
`timeout --preserve-status`, ...), the lesson gets the smallest edit that
makes it work with busybox (for example `netstat -tan` for `ss -tan`),
keeping its point and its recorded output honest. `tools/check_exercises.py
--guest` checks that every command a lesson shows exists in the guest and
that every demo compiles there; the smoke test runs one lesson's session
end to end.

## Decided in conversation

- Three steps per exercise, in the course's order, with a terminal on
  every exercise.
- busybox `sh` and `vi`, no bash, for now.
- The test button stays, and runs the tests visibly in the terminal; the
  results panel stays.

## My calls (the owner can still change them)

- Approach 1, a guest multiplexer, for the reliability reasons above.
- `make` added, and `gcc` as a wrapper for TinyCC, so the lesson commands
  and `make test` work as written.
- The terminal user is `learner`, separate from the job user `student`.
- One folder per exercise, demo and exercise files together.
- `#/ex/<slug>` reopens the last visited step; first visit opens Learn.
- Click-to-run buttons on `$ ` lines.
- The button's terminal transcript is rendered by the page from the job's
  results, not produced by running `make test` in the shell.
- The raw Console view goes away.
- A reboot may take the shell and the learner's extra files with it (the
  solution is restored); leaving an exercise asks first if a program is
  running in its terminal.
- The learner's processes are paused while a test job runs.
- The test transcript is printed only at an idle prompt.
- Small lesson edits so every shown command works with busybox; no extra
  packages beyond `make`.

## Left to the builder

- The exact console encoding and message names, and how `clmux` is built.
- How `clmux` runs jobs (in C, or by calling the existing script).
- Panel sizes, the split between editor and terminal, and the dim style of
  the transcript.
- How the lesson HTML is split (at build time into separate files or with
  markers in one file).
- Test structure, as long as the anti-goals are covered by tests or the
  smoke test.
