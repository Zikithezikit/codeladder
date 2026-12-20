# CodeLadder

Learn the Linux system-call API in C, one rung at a time: files, processes,
pipes, signals, threads and sockets, in 30 short exercises.

**https://codeladder.pages.dev**

Each exercise is a small C function you implement against real tests. The
site runs a real 64-bit Linux (RISC-V, Linux 4.15, musl, TinyCC) inside your
browser tab, compiles your code there and runs the tests against the real
kernel. No install, no account; your code and progress stay in your browser.
When a test fails, the mentor explains what went wrong: errno and signal
names in plain English, compiler messages, leaked file descriptors, zombie
processes, and common Linux API mistakes in your code.

## Work locally

Every exercise also downloads with one command, and runs with `make test`
using your own compiler on any Linux machine (or WSL):

```bash
curl -fsSL https://codeladder.pages.dev/dl/copy-file.tar.gz | tar xz && cd copy-file && make test
```

`make sanitize` runs the same tests with AddressSanitizer and
UndefinedBehaviorSanitizer.

## The ladder

| Unit | Exercises |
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
python3 tools/check_exercises.py --guest   # also in the native RISC-V guest (needs image/out, Docker)
sh image/build.sh          # rebuild the Linux guest (Docker; pinned and reproducible)
```

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the site, the in-browser
  Linux, the runner and the mentor fit together.
- [docs/EXERCISES.md](docs/EXERCISES.md): how to write an exercise.
- [vendor/linux/SOURCES.md](vendor/linux/SOURCES.md): licenses and sources
  of the emulator, kernel and Linux userland.

The site is static and deploys to Cloudflare Pages from `main`
(build command `npm run build`, output directory `dist`).

## License

MIT for CodeLadder itself (see [LICENSE](LICENSE)). The Linux guest in
`vendor/linux/` bundles third-party software under its own licenses
(TinyEMU: MIT; Linux: GPL-2.0; Alpine packages: various), listed with
their sources in [vendor/linux/SOURCES.md](vendor/linux/SOURCES.md).
