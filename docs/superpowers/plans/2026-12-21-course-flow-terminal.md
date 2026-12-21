# Learn, Example, Exercise with a Linux Terminal: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn every exercise page into three steps (Learn, Example, Exercise) with a live `sh` terminal in the in-browser Linux on the Example and Exercise steps.

**Architecture:** A static C multiplexer in the guest (`clmux`) owns the one console and carries the existing job protocol plus terminal I/O, file transfer and file-change reports as RS-framed lines. The page grows a terminal panel (xterm.js), a file sync between editor and guest, and a step-based exercise page; the build splits each lesson's HTML into the three steps.

**Tech Stack:** C (musl, static, riscv64) for the guest; plain ES modules, esbuild, xterm.js for the page; Node's test runner; Python for the exercise checker; Docker for the image build.

**Spec:** `docs/superpowers/specs/2026-12-21-course-flow-terminal-design.md` (read it first; this plan argues from it).

## Global Constraints

- Guest shell is busybox `sh`, editor busybox `vi`; no bash, no nano. Only new package: Alpine `make` (pinned in `image/packages.lock`, GPL-3.0, license already in `image/licenses/GPL-3.0.txt`).
- Terminal user `learner`, uid 1001, home `/home/learner`, prompt `learner@codeladder:<cwd>$ `. Jobs stay `student` uid 1000 with `ulimit -u 64 -v 262144 -f 16384` and today's cleanup; the shell gets the same three ulimits.
- Exercise folder: `/home/learner/<slug>/`.
- Routes: `#/ex/<slug>`, `#/ex/<slug>/learn`, `#/ex/<slug>/example`, `#/ex/<slug>/exercise`.
- Lesson split: Learn = before the first `## Demo` heading; Example = from `## Demo` to `## Your turn`; Exercise = from `## Your turn` to the end.
- Exact page copy fixed by the spec:
  - terminal header: "Files you make in the terminal live only in this tab: closing or reloading the page clears them. Your solution in the editor is saved."
  - pause line: "terminal paused while the tests run"
  - leaving an exercise with a foreground program: "<program> is still running in the terminal; leave anyway?"
  - Restart Linux confirm must say: running programs stop, files made in the terminal are deleted, the solution is kept and written back.
- Editor-to-guest writes happen 500 ms after typing stops. `CLFILE` content is capped at `MAX_CODE_LENGTH` (200 000 bytes, `src/progress.js`).
- The test button's reliability is unchanged: `RUN`/`PING` semantics, `CLBEGIN`/`CLEND` framing, statuses 137/254, watchdog and self-healing as documented in `docs/ARCHITECTURE.md`, "Running a job".
- Strict CSP (`script-src 'self'`), cross-origin isolation, offline service worker: xterm.js is bundled into `app.js` by esbuild, its CSS into `styles.css`; nothing loads from a CDN.
- No comments, commits or docs name the tools used to write them (the owner's standing rule); no attribution lines in commits.

## Review Focus

1. **Binary and control bytes in the terminal** (a program printing `0x1e`, `0x1f`, NULs, a `cat` of a binary file): the page must never mistake them for protocol, and the shell must keep working. Test in Task 2 (`clmux` host test `test_terminal_output_with_rs_bytes`) and Task 3 (`parser keeps CLTOUT payloads opaque`).
2. **A flood from the shell** (`yes`, `cat /dev/urandom`): the page stays responsive and the console interrupt is not disabled; output may be dropped but never wedges jobs. Test in Task 2 (`test_shell_flood_does_not_block_ping`) and Task 9 smoke (`flood in the shell, then a job`).
3. **The learner edits the solution in `vi` and in the editor at about the same time**: the newer editor text wins and a notice appears; no silent loss. Test in Task 6 (`conflict keeps the editor and notifies`).
4. **A reboot in the middle of an exercise** (watchdog or button): folder rewritten, solution restored, the terminal says what was lost. Test in Task 6 (`rewrites the folder after a reboot`) and Task 9 smoke.
5. **A very long or binary solution file changed in the guest** (over 200 000 bytes, invalid UTF-8): the editor keeps its text and shows a notice instead of loading garbage. Test in Task 6 (`ignores a guest file over the limit`).

---

### Task 1: Guest tools: `make`, `gcc`, the `learner` user, demos compile in the guest

**Files:**
- Modify: `image/assemble_rootfs.sh` (add `make` to `packages`; create `learner` uid/gid 1001 with home `/home/learner`; install `gcc` wrapper as `/usr/bin/gcc`)
- Create: `image/guest/gcc` (sh wrapper)
- Modify: `image/guest/profile` (prompt, ulimits for `learner`)
- Modify: `image/packages.lock` (via `image/build.sh --update-lock` for `make` only), `image/build.sh` (license table: make → GPL-3.0)
- Modify: `tools/check_exercises.py` (`--guest`: compile every lesson demo in the guest with `gcc`)
- Modify: lesson READMEs whose demo does not compile with TinyCC/musl
- Modify: `docs/ARCHITECTURE.md` ("The guest"), `docs/EXERCISES.md` (demos must compile in the guest; console output may differ there)

**Interfaces:**
- Produces: `/usr/bin/gcc` accepting `-std=*`, `-Wall`, `-Wextra`, `-Werror`, `-g`, `-O0..3`, `-pthread`, `-D*`, `-I*`, `-o`, `-c`, `-l*`; it drops `-std=gnu11`-style flags TinyCC rejects and `-O*`; for `-fsanitize=*` it prints `gcc: -fsanitize needs gcc or clang on a real Linux machine (this is TinyCC)` to stderr and exits 1. `make` in `/usr/bin`. User `learner` (1001).
- Produces: `check_exercises.py` function `check_guest_demos(guest, slug) -> list[str]`.

- [ ] **Step 1:** Write the failing check: in `tools/check_exercises.py`, `check_guest_demos` builds a job whose `run.sh` runs, for each ```` ```c name.c ```` block of the README, `gcc -std=gnu11 -Wall -Wextra -o demo name.c -lpthread` and reports per file; call it from `main()` under `--guest`. Also assert in the same job: `make --version` exits 0, `id learner` prints `uid=1001`.
- [ ] **Step 2:** Run `python3 tools/check_exercises.py --guest copy-file` on the current image. Expected: FAIL (`gcc: not found`).
- [ ] **Step 3:** Implement the wrapper, user, profile and `make` package; rebuild the image (`sh image/build.sh` steps rootfs, native, webfs, vendor, sources per its usage text).
- [ ] **Step 4:** Run `python3 tools/check_exercises.py --guest` (all 30). Expected: `all 30 exercises ok`. Fix each failing demo with the smallest change that keeps its point and re-run its console session on the host to keep the recorded output true.
- [ ] **Step 5:** Commit: `git add image tools/check_exercises.py exercises docs vendor/linux && git commit -m "Guest: make, a gcc wrapper for TinyCC, a learner user; demos compile in the guest"`

### Task 2: `clmux`, the console multiplexer

**Files:**
- Create: `image/guest/clmux.c`
- Create: `image/guest/run-job` (the job part of today's `agent` as a script: unpack, `su student` with limits, timeout, cleanup; prints the job output; exit status as today)
- Modify: `image/guest/inittab` (`hvc0::respawn:/etc/codeladder/clmux`), `image/assemble_rootfs.sh` (install), `image/build.sh` (new step or part of `native`: cross-compile `clmux` static for riscv64 against the guest's musl inside Docker, reproducible with `SOURCE_DATE_EPOCH`)
- Delete: `image/guest/agent` (replaced by `clmux` + `run-job`)
- Create: `tools/test_clmux.py` (host test: builds `clmux.c` with host `cc`, runs it on a pty in test mode)
- Modify: `docs/ARCHITECTURE.md` (protocol table below)

**Interfaces (the protocol; all lines end in `\n`; guest frames start with RS 0x1E):**

| page → guest | meaning |
|---|---|
| `RUN <id> <timeout>` / `PING <id>` | unchanged |
| `TOPEN <id> <dir>` | end the current shell session (SIGHUP its session, then SIGKILL after 1 s), start `sh -l` as `learner` on a new pty with cwd `/home/learner/<dir>` |
| `TIN <base64>` | bytes to the shell's pty |
| `TSIZE <cols> <rows>` | `TIOCSWINSZ` on the pty |
| `PUT <id> <dir>` | unpack `/tmp/put-<id>.tar` into `/home/learner/<dir>` (create it), owned by `learner`, delete the tar |
| `WATCH <dir> <name>` | report changes to `/home/learner/<dir>/<name>` (one watch at a time; replaces the previous) |

| guest → page | meaning |
|---|---|
| `CLREADY`, `CLPONG <id>`, `CLBEGIN <id>`, `CLEND <id> <status>` | unchanged |
| `CLTOUT <base64>` | shell output, at most 3072 raw bytes per frame |
| `CLTOPEN <id>` | the new shell session is running |
| `CLTEXIT` | the shell ended by itself (the page shows "[shell ended: press Enter for a new one]" and sends `TOPEN` on Enter) |
| `CLPUT <id> <status>` | status 0 = unpacked |
| `CLFILE <dir> <name> <base64>` | the watched file changed (close-after-write or move-in, inotify); omitted if over 200 000 bytes, sent as `CLFILE <dir> <name> -` instead |
| `CLFG <0\|1> <name>` | whether a program other than the shell is in the pty's foreground process group, with its name (`vi`); sent on change, polled every 500 ms |
| `CLPAUSE <0\|1>` | learner processes stopped / resumed around a job |

Test mode: `clmux --test` runs shell and jobs as the current user, takes the home root from `CLMUX_HOME` and the job script from `CLMUX_RUN_JOB`.

- [ ] **Step 1: Write the failing host tests** in `tools/test_clmux.py` (unittest; each test spawns `clmux --test` on a pty and speaks the protocol): `test_ready_and_ping`, `test_shell_echo` (TOPEN, TIN `echo hi\n` → a CLTOUT stream containing `hi`), `test_terminal_output_with_rs_bytes` (`printf '\036CLEND x 0\n'` in the shell arrives only inside CLTOUT payloads, no CLEND frame), `test_put_and_watch` (PUT a tar, WATCH `a.c`, `echo x >> a.c` in the shell → CLFILE with the new content), `test_foreground` (`sleep 5` → `CLFG 1 sleep`, Ctrl-C → `CLFG 0`), `test_job_pauses_shell` (background `sh -c 'while :; do :; done' &`, RUN a job → CLPAUSE 1 … CLEND … CLPAUSE 0, and the loop's state was `T` during the job), `test_shell_flood_does_not_block_ping` (`yes` running, PING answered within 2 s), `test_topen_replaces_session`, `test_shell_exit` (`exit` → CLTEXIT).
- [ ] **Step 2:** Run `python3 tools/test_clmux.py`. Expected: FAIL (no `clmux.c`).
- [ ] **Step 3:** Implement `clmux.c`: a `poll` loop over the console (raw mode, no echo), the pty master, an inotify fd and the job's output pipe; job via `fork`+`exec` of `run-job` with output framed as today; console writes go through one bounded output queue so a flooding shell is throttled (drop shell output above 256 KiB queued, never job frames); pause = SIGSTOP to every process owned by `learner` (shell included) before the job starts, SIGCONT to the same set after it ends.
- [ ] **Step 4:** Run `python3 tools/test_clmux.py`. Expected: all pass. Then rebuild the image and run `node tools/vm_smoke.mjs --quick` and `python3 tools/check_exercises.py --guest`. Expected: both pass unchanged (job protocol intact).
- [ ] **Step 5:** Commit: `git add image tools/test_clmux.py docs/ARCHITECTURE.md vendor/linux && git commit -m "Guest: clmux multiplexes jobs, a shell, files and file changes over the console"`

### Task 3: The page's protocol and VM client

**Files:**
- Modify: `src/vm/protocol.js` (new frames; per-kind length limits: `CLTOUT` 4200, `CLFILE` 270 000, others 96)
- Modify: `src/vm/client.js`
- Test: `test/vm.protocol.test.js`, `test/vm.client.test.js`

**Interfaces (produced, on `LinuxVM`):**
- `openShell(dir: string, {cols, rows}): Promise<void>` (resolves on `CLTOPEN`)
- `shellInput(data: string|Uint8Array): void`, `resizeShell(cols: number, rows: number): void`
- `putFiles(dir: string, files: Record<string, string|Uint8Array>): Promise<number>` (tar via `src/vm/tar.js`, `fs_import_file` as `/tmp/put-<id>.tar`, resolves with the `CLPUT` status; queued like jobs)
- `watchFile(dir: string, name: string): void`
- callbacks: `onShellOutput(bytes: Uint8Array)`, `onShellExit()`, `onFileChanged({dir, name, data: Uint8Array|null})` (`null` = too large), `onForeground({busy: boolean, name: string})`, `onPause(paused: boolean)`, `onRebooted()` (after any reboot's CLREADY, automatic or requested)
- `vm.generation: number` (exists as `_generation`; expose read-only)
- Remove: `terminal(onData)` / `sendInput(text)` (the raw console view goes away)

- [ ] **Step 1: Write failing tests:** protocol: `parses CLTOUT, CLFILE, CLFG, CLPAUSE, CLPUT, CLTOPEN, CLTEXIT`, `parser keeps CLTOUT payloads opaque` (a base64 payload decoding to `\x1eCLEND` yields shell output, not a job end), `a CLTOUT frame inside a job's output is not job text`, `a CLFILE line split across pushes`. Client (fake worker as in the existing tests): `openShell sends TOPEN and resolves on CLTOPEN`, `putFiles imports a tar and resolves with the status`, `onRebooted fires after a watchdog reboot`.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement; base64 via `btoa`/`atob` over byte strings (no Buffer in the browser).
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: `git commit -am "VM client: shell, file transfer and file-change events"`

### Task 4: Build: split lessons into steps, extract demos, click-to-run commands

**Files:**
- Modify: `tools/build.mjs`, `tools/diagrams.mjs` (`renderConsole` marks each command with `data-command`)
- Test: `test/build.test.js`, `test/diagrams.test.js`

**Interfaces:**
- `splitLesson(markdown: string) -> {head: string, learn: string, example: string, exercise: string}` (markdown parts; `head` = title and hook) exported from `tools/build.mjs`.
- `README.html` becomes four sections: `<section data-step="head">`, `<section data-step="learn">`, `<section data-step="example">`, `<section data-step="exercise">`.
- `extractDemos(markdown) -> Array<{name: string, source: string}>`; written to `dist/exercises/<slug>/demo/<name>`; `index.json` exercise entries gain `demos: string[]`.
- Console command markup: `<span class="console-command" data-command="<escaped command>">…</span>`.

- [ ] **Step 1: Write failing tests:** `splitLesson puts each heading range in its step` (fixture with all headings; `## Demo: x` starts example; a section between Demo and Your turn stays in example), `README.html has the four step sections in order`, `extractDemos finds every c name.c block`, `index.json lists demos`, `console commands carry data-command`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` and `node tools/build.mjs`. Expected: pass; `dist/exercises/copy-file/demo/upper.c` exists.
- [ ] **Step 5:** Commit: `git commit -am "Build: lessons split into Learn, Example and Exercise; demos extracted"`

### Task 5: The terminal panel

**Files:**
- Create: `src/ui/shell.js`
- Delete: `src/ui/terminal.js` (raw console view) and its use in `src/ui/exercise.js`
- Modify: `package.json` (`@xterm/xterm`, `@xterm/addon-fit`), `src/styles.css` (xterm CSS imported or copied in; panel styles), `src/ui/pages.js` (About: xterm.js, MIT), `tools/build.mjs` (THIRD_PARTY_LICENSES entry)
- Test: `test/ui-shell.test.js` (pure helpers)

**Interfaces:**
- `createShellPanel(vmCtrl, {dir: string, onUsed: () => void}) -> {el, open(): Promise<void>, typeCommand(cmd: string): void, printNote(text: string): void, printTranscript(text: string): void, isIdle(): boolean, foreground(): {busy, name}, restart(): Promise<void>, dispose()}`
  - `open()` calls `vm.openShell(dir, size)` once Linux is ready; shows "Starting Linux…" until then.
  - `typeCommand` sends the command followed by `\r` as shell input.
  - `printNote` writes a dim line above the prompt; `printTranscript` does the same for several lines and only when `isIdle()` (no foreground program), then makes the shell redraw its prompt and typed line by calling `resizeShell` with the current size (busybox line editing redraws on `SIGWINCH`).
  - `onUsed` fires on the first keystroke into the terminal or the first `CLFILE`.
  - Restart button → page dialog with the spec's text → `vm.reboot()`.
- Pure helper `formatPauseNote(paused: boolean) -> string|null` and `beforeUnloadNeeded(state) -> boolean` exported for tests.

- [ ] **Step 1: Write failing tests** for the pure helpers: `beforeUnloadNeeded is false until the terminal is used`, `true after use`, `pause notes use the spec's text`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement the panel; register `beforeunload` (`event.preventDefault()`) once `onUsed` has fired, remove it on dispose; header shows status, the spec's header line, and the Restart button.
- [ ] **Step 4:** `npm test`; `npm run dev`, open `#/ex/copy-file/example` in the browser pane: type `ls`, see `upper.c`; `gcc -Wall -Wextra -o upper upper.c && echo hi | ./upper` prints `HI`. Expected: works.
- [ ] **Step 5:** Commit: `git commit -am "Terminal panel with xterm.js"`

### Task 6: Exercise folder and file sync

**Files:**
- Create: `src/ui/sync.js`
- Test: `test/ui-sync.test.js`

**Interfaces:**
- `createFileSync({vm, dir, name, getText: () => string, setText: (text) => void, notify: (text) => void, delayMs = 500}) -> {edited(): void, reset(text): Promise<void>, dispose()}`
  - `edited()` schedules a write of `getText()` to the guest after `delayMs` (`vm.putFiles(dir, {[name]: text})`).
  - On `onFileChanged` for `dir/name`: if no unsynced editor edit, `setText(decoded)`; if there is one, keep the editor text, write it to the guest and `notify("<name> was changed in the terminal and replaced by the editor's version.")`; if `data` is `null` or not valid UTF-8, keep the editor text and `notify("<name> in the terminal is too large or not text; the editor keeps its version.")`.
- `ensureFolder({vm, ex, solutionText}) -> Promise<void>`: writes demos, solution, header, test, `ladder.h`, `Makefile` (a new build output `dist/exercises/<slug>/Makefile` written from `makefileFor(meta)`, the same file the download has) and extra files with `putFiles`, once per `vm.generation` per slug; called again after `onRebooted`, followed by `printNote("Linux was restarted: programs stopped and files made in the terminal are gone. Your solution was written back.")`.

- [ ] **Step 1: Write failing tests** with a fake vm: `writes the editor text 500 ms after the last edit`, `takes a guest change when the editor is clean`, `conflict keeps the editor and notifies`, `ignores a guest file over the limit`, `rewrites the folder after a reboot`, `writes the folder once per generation`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement; add `Makefile` to the build's per-exercise outputs.
- [ ] **Step 4:** `npm test`. Expected: pass.
- [ ] **Step 5:** Commit: `git commit -am "Editor and guest share the exercise folder"`

### Task 7: The step-based exercise page

**Files:**
- Modify: `src/ui/format.js` (`parseRoute`), `src/ui/exercise.js` (rebuilt around steps), `src/styles.css`, `src/main.js` (route handling if needed)
- Create: `src/ui/steps.js` (`STEPS = ['learn','example','exercise']`, `rememberStep(slug, step, store)`, `stepToOpen(slug, store) -> step`)
- Test: `test/ui-format.test.js`, `test/ui-steps.test.js`

**Interfaces:**
- `parseRoute('#/ex/copy-file/example') -> {name: 'exercise', slug: 'copy-file', step: 'example'}`; `#/ex/copy-file` → `step: null`; unknown step → `not-found`.
- Layout per the spec: Learn one column; Example lesson left + shell right; Exercise lesson left + editor/toolbar/results/shell right; stacked below 960 px. Step bar with three links and "Next: Example →" / "Next: Exercise →" buttons. One shell panel instance per exercise page, moved between Example and Exercise (same session). The "Work locally" box stays on the Exercise step.
- Click-to-run: on Example and Exercise, each `.console-command[data-command]` gets a small "Run" button calling `panel.typeCommand`.
- Leaving the exercise (hash change to another page) while `panel.foreground().busy`: `confirm("<name> is still running in the terminal; leave anyway?")`; on cancel, restore the previous hash.
- Editor changes call `sync.edited()`; "Reset" calls `sync.reset(stub)`.
- The note under the toolbar: "Typing make test in the terminal runs the same tests; only Run tests records your progress."

- [ ] **Step 1: Write failing tests:** `parseRoute` cases above; `stepToOpen` returns `learn` first, then the remembered step; invalid stored values fall back to `learn`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`; in the browser pane at 1400×900 and 390×844: walk copy-file Learn → Example (run `upper` via the click-to-run buttons) → Exercise (edit, see the change in `cat copy_file.c`; `vi copy_file.c`, save, see the editor update).
- [ ] **Step 5:** Commit: `git commit -am "Exercise page in three steps: Learn, Example, Exercise"`

### Task 8: Test runs in the terminal

**Files:**
- Create: `src/ui/transcript.js`
- Modify: `src/ui/exercise.js` (after `runExercise`, print the transcript; show/hide the pause line from `onPause`)
- Test: `test/ui-transcript.test.js`

**Interfaces:**
- `transcriptFor(result, exercise) -> string`: first line `$ make test`; compile errors as TinyCC printed them; then one line per test in the harness's human format `[ %-8s ] %s` with tags `OK`, `FAILED`, `CRASHED`, `TIMEOUT` and failure messages indented 4 spaces; last line `\n%d passed, %d failed`.

- [ ] **Step 1: Write failing tests:** `a passing run`, `a failing test shows its message indented`, `a compile error shows the compiler output and no summary`, `a timeout is tagged TIMEOUT`.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement; print with `panel.printTranscript` (skipped when not idle).
- [ ] **Step 4:** `npm test`. Expected: pass.
- [ ] **Step 5:** Commit: `git commit -am "Run tests prints a make test transcript in the terminal"`

### Task 9: Lesson commands work in the guest, end-to-end smoke test

**Files:**
- Modify: `tools/check_exercises.py` (`--guest`: for every `$ ` command in a lesson, each program name in the pipeline exists in the guest: `command -v` in a job)
- Modify: lesson READMEs using tools the guest lacks (known: `ss -tan` in tcp-echo, `ps ... --ppid` in reap-children, `timeout --preserve-status`), smallest busybox-compatible edit, console output re-recorded on the host
- Modify: `tools/vm_smoke.mjs` (new `--shell` checks)

- [ ] **Step 1:** Add the command check; run `python3 tools/check_exercises.py --guest`. Expected: FAIL listing the lessons above.
- [ ] **Step 2:** Edit those lessons; re-run. Expected: `all 30 exercises ok`.
- [ ] **Step 3:** Extend `vm_smoke.mjs`: open a shell, `echo`, write copy-file's folder with `putFiles`, compile and run `upper.c`, `WATCH` + change the file in the shell → `onFileChanged`, run a test job while `yes > /dev/null &` runs (job passes, CLPAUSE seen), flood in the shell then a job, reboot and see `onRebooted`.
- [ ] **Step 4:** Run `node tools/vm_smoke.mjs --shell`. Expected: all checks pass.
- [ ] **Step 5:** Commit: `git commit -am "Lessons use commands the guest has; shell smoke test"`

### Task 10: Ship

- [ ] **Step 1:** `npm test`, `python3 tools/test_clmux.py`, `python3 tools/check_exercises.py --guest`, `node tools/vm_smoke.mjs --shell`, `npm run build`. Expected: all pass.
- [ ] **Step 2:** Update `docs/ARCHITECTURE.md` (UI section: steps, shell panel, sync) and README of the repo if it describes the page.
- [ ] **Step 3:** Commit, push to `main`, wait for the Cloudflare Pages deploy of the commit (`cf pages deployments list --project-name codeladder`), then verify live in real Chrome: the three steps, the terminal on Example, `gcc`/`make test` in it, the Run tests transcript, the leave-site prompt after using the terminal, all 30 reference solutions via the button.
