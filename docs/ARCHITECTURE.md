# CodeLadder architecture

CodeLadder is a fully static, Hebrew-first practice site for C, in the
spirit of Exercism. Students solve small exercises in the browser; the
code is compiled and tested in the browser too. There is no server and
no account: progress lives in `localStorage` and can be exported as JSON.

## Overview

```
exercises/<slug>/        one folder per exercise (see docs/EXERCISES.md)
exercises/units.json     the ladder: ordered units and their exercises
harness/ladder.h         the C test harness every test file includes
vendor/xcc/              in-browser C compiler (xcc built to wasm by CI)
  cc.wasm                  the compiler, a WASI program
  sysroot.json             headers + libc, mounted at /usr
src/                     the web app (plain ES modules, bundled by esbuild)
tools/                   generators, checkers, build script
index.html               app shell
dist/                    build output (git-ignored), deployed to Cloudflare Pages
```

Build: `npm run build` runs `tools/build.mjs`, which bundles `src/main.js`
and the worker with esbuild into `dist/`, copies `index.html`, styles,
`vendor/xcc` to `dist/xcc/`, `harness/ladder.h` to `dist/harness/`, and
writes the exercise data described below to `dist/exercises/`.

Hosting: Cloudflare Pages, connected to the GitHub repository. Pages runs
`npm ci && npm run build` and serves `dist/`. Headers live in
`public/_headers`, copied to `dist/_headers`.

## Exercise data (build output)

`dist/exercises/index.json`

```json
{
  "track": "c",
  "units": [
    {"id": "basics", "title_he": "...", "title_en": "...", "exercises": ["hello-world", "..."]}
  ],
  "exercises": {
    "leap": {"slug": "leap", "title_he": "שנה מעוברת", "title_en": "Leap",
             "unit": "basics", "difficulty": 1, "concepts_he": ["..."]}
  }
}
```

`dist/exercises/<slug>.json`

```json
{
  "slug": "leap",
  "module": "leap",
  "title_he": "...", "title_en": "...", "difficulty": 1, "concepts_he": [],
  "unit": "basics",
  "description_html": "<h1>...</h1>...",
  "editable": "leap.c",
  "files": {"leap.c": "<stub>", "leap.h": "<header>"},
  "test_file": "test_leap.c",
  "test_source": "<generated test code>",
  "tests": [{"id": "test_year_not_...", "description": "year not divisible by 4 ..."}]
}
```

`description_html` is rendered from `description.he.md` at build time
(`marked`), then post-processed for direction: every `<pre>` and `<code>`
gets `dir="ltr"`; the result is wrapped so prose is RTL. `tests` is
extracted from the `RUN_TEST(id, "description")` lines of the test file.

## Running code: `src/runner/`

The compiler runs in a dedicated Web Worker (`src/runner/worker.js`),
built as a separate bundle `dist/worker.js`.

Worker startup:
1. fetch `/xcc/cc.wasm` and `/xcc/sysroot.json`;
2. build an in-memory filesystem with `@bjorn3/browser_wasi_shim`:
   `/usr/include/...`, `/usr/lib/wcrt0.a`, `/usr/lib/wlibc.a` from the
   sysroot, and an empty `/work` directory; xcc's root is `/usr`;
3. compile the compiler module once (`WebAssembly.compile`) and keep it.

A run (`{files, sources, timeoutMs}`):
1. write `files` into `/work`;
2. run `cc -Wall -I/work -o /work/a.wasm <sources...>` with args/env
   `PWD=/work`, capturing stderr; non-zero exit means a compile failure;
3. instantiate `/work/a.wasm` with a fresh WASI instance and run `_start`,
   capturing stdout/stderr; a `WebAssembly.RuntimeError` (or a
   `RangeError` from stack exhaustion) is a runtime trap;
4. post the raw result back.

Timeouts: the main thread terminates the worker when a run exceeds
`timeoutMs` (default 5000) and starts a fresh one (the compiler bytes are
cached by the service worker, so this is fast). This is how infinite
loops are stopped.

Main-thread API, `src/runner/client.js`:

```js
import { CRunner } from './runner/client.js';
const runner = new CRunner();          // spawns the worker lazily
await runner.warmUp();                 // optional: load the compiler early
const result = await runner.run({
  files: {'leap.c': '...', 'leap.h': '...', 'test_leap.c': '...', 'ladder.h': '...'},
  sources: ['test_leap.c', 'leap.c'],
  timeoutMs: 5000,
});
```

`result`:

```js
{
  status: 'passed' | 'failed' | 'compile-error' | 'crashed' | 'timeout' | 'internal-error',
  compile: { exitCode, stderr, diagnostics: [Diagnostic] },
  run: { exitCode, stdout, stderr, trap: null | { kind, message } } | null,
  tests: [{ id, description, status: 'pass' | 'fail' | 'crash' | 'not-run',
            output: '<what the test printed>', failure: null | Failure }],
  summary: { passed, failed, total },
  durationMs,
}
Diagnostic = { file, line, severity: 'error' | 'warning', message, hint: null | HintRef }
Failure    = { line, kind, expr, expected, actual }   // from ladder.h FAIL records
trap.kind  = 'out-of-bounds' | 'divide-by-zero' | 'integer-overflow' | 'unreachable'
           | 'stack-overflow' | 'indirect-call' | 'other'
```

`src/runner/protocol.js` parses `ladder.h` output (see the comment at the
top of `harness/ladder.h`) into `tests`. When a trap happens, the test
that had a START but no PASS/FAIL gets status `crash`; later tests are
`not-run` (their ids come from the exercise's `tests` list).

## The automated mentor: `src/mentor/`

Three sources of feedback, all with Hebrew explanations that keep the
English term in parentheses:

1. `diagnostics.js`: parses xcc's stderr. Its format is
   `file.c(LINE): message` for errors and `file.c(LINE): warning: message`
   for warnings, each followed by the source line and a `^~~` marker.
   Each diagnostic is matched against `hints.he.js` by regex to attach a
   Hebrew explanation.
2. `lint.js`: a small static checker for common beginner mistakes in C,
   run on the student's file before compiling. Works on a token stream
   (comments and string literals stripped), not on raw regexes over
   source. Each rule has an id (`CL001`...), a severity (`info`,
   `warning`), a location, and a Hebrew explanation in `rules.he.js`
   saying what is wrong, why it matters, and how to fix it.
3. Runtime traps: `hints.he.js` also explains each `trap.kind` (for
   example, out-of-bounds memory access usually means an array index past
   the end or a missing `'\0'`).

Interface:

```js
import { lint } from './mentor/lint.js';            // (source) => [Finding]
import { parseDiagnostics } from './mentor/diagnostics.js'; // (stderr) => [Diagnostic]
import { explainDiagnostic, explainTrap, RULES } from './mentor/hints.he.js';
Finding = { rule: 'CL001', line, column, severity, title_he, explanation_he, term_en }
```

## UI: `src/`

- Hash router: `#/` (the ladder: units and exercises with progress),
  `#/ex/<slug>` (exercise page), `#/glossary` (terms), `#/about`.
- Exercise page: description on the right (RTL prose), editor on the left
  (CodeMirror 6, `@codemirror/lang-cpp`, always `dir="ltr"`), with tabs for
  the editable `.c` file and the read-only `.h` file. Buttons: run tests
  (Ctrl/Cmd+Enter), reset to stub. Below: results panel (each test with
  status, the failure rendered in Hebrew: "ציפינו ל-X אבל התקבל Y", the
  test's printed output), compiler diagnostics with hints, mentor
  findings, runtime trap explanation.
- Progress (`src/progress.js`): `localStorage` key `codeladder:v1`,
  `{version: 1, exercises: {slug: {code, status: 'started'|'passed', passedAt, runs}}}`.
  Code autosaves (debounced). Export downloads JSON; import validates and
  merges.
- Mixed direction text: the page is `dir="rtl" lang="he"`. Code, file
  names, identifiers, compiler output and test expressions are wrapped
  with `<bdi dir="ltr">`/`dir="ltr"` blocks via the helpers in
  `src/bidi.js`, so punctuation and numbers never jump sides.
- Terms: the first mention of a term shows the English in parentheses,
  e.g. "מצביע (pointer)". `src/glossary.he.js` holds the list.

## Offline and caching: `src/sw.js`

A service worker caches the compiler (`/xcc/cc.wasm`, `/xcc/sysroot.json`)
and the app shell. Compiler files are cache-first keyed by the xcc
version; app files are stale-while-revalidate. The second visit starts
without network.

## CI: `.github/workflows/`

- `build-xcc.yml`: builds xcc at `tools/xcc.sha` and commits `vendor/xcc`.
- `ci.yml`: on every push and PR: regenerates tests and fails if they
  changed (`generate_tests.py --check`), runs `check_exercises.py --xcc`
  (reference solutions must pass under gcc with sanitizers and under the
  in-browser compiler; stubs must compile), runs the JS unit tests
  (`node --test`), and builds the site.
