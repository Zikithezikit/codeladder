<img src="public/logo.svg" width="120" height="120" alt="The CodeLadder logo: a ladder in yellow boots, taking a step up">

# CodeLadder

Thirty short lessons on the Linux system-call API in C: files, processes,
pipes, signals, threads and sockets.

**https://codeladder.pages.dev**

If you can write some C and wonder what Linux does when your program
runs, start there. There's nothing to install and no account to make.

Every lesson has three steps: Learn, where you read; Example, a finished
program to compile and run; and Exercise, a small C function you write
yourself and check with real tests. The page is drawn as the two sides of
a system call: what you read and write on a light side, what Linux offers
and answers (the calls, commands, test results and the terminal) on a
dark teal side, with a yellow line between them.

A real 64-bit Linux (RISC-V, Linux 4.15, musl, TinyCC) runs inside your
browser tab. It compiles your code there, and the tests run against its
kernel. You also get a terminal in it (`sh`, `vi`, `gcc`, `make`,
`strace`), on the home page and on the Example and Exercise steps: press
Run beside a command, edit your solution in `vi` or in the editor (they
share the exercise folder), and run `make test` yourself. The manual is
there too: `man 2 open` for a system call, `man ls` for a command. Your
code and progress stay in your browser. Files you make in the terminal
last until you close or reload the tab.

When something goes wrong, the site explains it: compiler errors, errno
and signal names in plain English, and common mistakes with Linux calls in
your code. When a test passes, it also looks for file descriptors you left
open and child processes nobody waited for.

The editor has a C assistant: clangd, the C language server, also compiled
to WebAssembly and running in your browser, for completions, documentation
on hover, signature help, live errors and go to definition. It sees the
same headers as the compiler in that Linux. There's a vim mode too.

Found a mistake, or a lesson that lost you?
[Open an issue](https://github.com/Zikithezikit/codeladder/issues).

## Work locally

Every lesson also downloads with one command, and runs with `make test`
and your own compiler on any Linux machine (or WSL):

```bash
curl -fsSL https://codeladder.pages.dev/dl/copy-file.tar.gz | tar xz && cd copy-file && make test
```

`make sanitize` runs the same tests with AddressSanitizer and
UndefinedBehaviorSanitizer.

## The lessons

| Unit | Lessons |
| --- | --- |
| File I/O with file descriptors | write-message, read-file, copy-file, count-lines, append-log, file-offsets |
| Errors and robust I/O | explain-errno, write-all, redirect-stdout |
| Files and directories | file-info, list-directory, make-directories, remove-tree |
| Processes | fork-basics, wait-for-child, decode-status, run-command, reap-children |
| Pipes and shared memory | pipe-message, capture-output, pipeline, named-pipe, shared-counter |
| Signals | signal-counter, read-with-timeout, terminate-child |
| Threads | parallel-sum, mutex-counter |
| Sockets | socketpair-echo, tcp-echo |

## Developing

Requirements: Node 22, and gcc for the exercise checks. Docker is only
needed to rebuild the Linux guest.

```bash
npm ci
npm run dev                # build into dist/ and serve it on http://127.0.0.1:8788
npm test                   # JavaScript unit tests
npm run check              # every exercise: reference passes, stub fails cleanly (gcc + sanitizers)
npm run vm:smoke -- --all  # every exercise in the browser's wasm Linux, headless in Node
npm run vm:smoke -- --shell   # the terminal: folder, shell, make test, vi, a reboot
python3 tools/test_clmux.py   # the guest's console multiplexer, on the host
python3 tools/check_exercises.py --guest   # also in the native RISC-V guest (needs image/out, Docker)
python3 tools/try_solution.py copy-file my.c [--host]   # run your own solution like the site does
sh image/build.sh          # rebuild the Linux guest (Docker; versions pinned in image/packages.lock)
sh image/build.sh sources  # pack the guest's complete corresponding source (see below)
sh image/clangd/build.sh   # rebuild clangd for the browser into vendor/clangd (Docker, about an hour)
```

The guest's Alpine packages come from Alpine edge, which keeps only the
newest revision of each package: once Alpine updates a pinned package,
`sh image/build.sh` can no longer download it. The `sources` step saves
the exact signed `.apk` files, and
`sh image/build.sh --apk-dir=image/out/sources/apk` rebuilds the same
guest from them, so keep that archive (see "Deploying").

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the site, the in-browser
  Linux, the runner and the mentor fit together.
- [docs/EXERCISES.md](docs/EXERCISES.md): how to write an exercise.
- [vendor/linux/SOURCES.md](vendor/linux/SOURCES.md): licenses and sources
  of the emulator, kernel and Linux userland.

## Deploying

The site is static and deploys to Cloudflare Pages from `main`
(build command `npm run build`, output directory `dist`). The build is
strict: it fails if an exercise, a mentor module, the VM worker or
`vendor/linux/` is missing (`npm run build -- --allow-missing` makes a
draft build that only warns).

- Set `CODELADDER_SITE_URL` in the Pages build environment to the site's
  address (default `https://codeladder.pages.dev`): it is written into
  every downloaded exercise's README.
- `vendor/linux/` contains GPL and LGPL software (the kernel, busybox,
  TinyCC, strace, elfutils, GNU make, some of the manual pages).
  Whenever a deploy serves a `vendor/linux/` for the first time, keep its
  complete corresponding source available:
  [vendor/linux/SOURCES.md](vendor/linux/SOURCES.md) links every upstream
  source, and `sh image/build.sh sources` packs all of it into
  `image/out/codeladder-linux-sources.tar` (about 220 MB). Attach it,
  with its `SHA256SUMS`, to a release of this repository named after the
  guest's hash (`linux-<hash>`, printed by `npm run build`); see
  [Releases](https://github.com/Zikithezikit/codeladder/releases).

## License

MIT for CodeLadder itself (see [LICENSE](LICENSE)). The Linux guest in
`vendor/linux/` bundles third-party software under its own licenses
(TinyEMU: MIT; Linux: GPL-2.0; Alpine packages: various), listed with
their sources in [vendor/linux/SOURCES.md](vendor/linux/SOURCES.md) and
with their license texts in `vendor/linux/licenses/`. The site's
JavaScript bundles CodeMirror, Lezer and a few small helpers (all MIT),
and its stylesheet the Atkinson Hyperlegible Next and Mono fonts (SIL
Open Font License 1.1); the build writes their license texts to
`dist/THIRD_PARTY_LICENSES.txt`.
