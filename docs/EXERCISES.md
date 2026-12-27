# Writing an exercise

Every exercise teaches one idea of the Linux system-call API through a
small C function the student implements. `exercises/copy-file/` is the
reference: read all its files before writing a new one.

```
exercises/<slug>/
  README.md             the lesson shown on the site and in the download
  <name>.h              the API: prototypes, types, documented (read-only for students)
  <name>.c              the stub the student edits
  test_<name>.c         the tests, using harness/ladder.h
  .meta/config.json     metadata
  .meta/example.c       reference solution
```

`<name>` is the slug with `-` replaced by `_` (e.g. `copy_file`).

## config.json

```json
{
  "slug": "copy-file",
  "title": "Copy a File",
  "unit": "file-io",
  "difficulty": 2,
  "concepts": ["open()", "read()", "write()", "close()", "short reads", "partial writes", "errno"],
  "syscalls": ["open", "read", "write", "close"],
  "built": "That's a small `cp`: two descriptors, a buffer and a loop.",
  "files": {
    "solution": "copy_file.c",
    "header": "copy_file.h",
    "test": "test_copy_file.c",
    "example": ".meta/example.c"
  },
  "timeout_seconds": 10
}
```

- `unit`: the unit id from `exercises/units.json`; order inside a unit
  comes from that file.
- `syscalls`: the functions the student calls, by their man-page names
  (`opendir`, `execvp`), not the kernel calls underneath (`getdents64`).
- `built`: a sentence or two shown when every test passes, saying what
  the student just built and where they have met it before. Backticks
  mark code. Keep it true and specific; without it the site says "Well
  done!".
- `difficulty`: 1 (easy) to 3 (hard).
- `timeout_seconds` (default 10): the time budget of a test run in the
  browser guest (which is ~10-30x slower than a laptop). Each test may
  run for half of it (at least 2 s) before it counts as hung; the job as
  a whole gets `timeout_seconds` plus 15 s for compiling. See "Time
  limits" in docs/ARCHITECTURE.md.
- Optional `extra_files`: other files the tests need (e.g. a helper
  program source), relative to the exercise folder.

## The API (`<name>.h`)

- One to three functions, each documented in the header: what it does,
  parameters, return value, and the error convention. The usual Linux
  convention: return `-1` and leave `errno` set by the failing call.
- Only concepts from this unit and earlier ones (see `units.json`).
- Include guards `<NAME>_H`.

## The stub (`<name>.c`)

- Includes the headers the solution will likely need, and its own header.
- Every function body has `/* Write your solution here. */`, casts unused
  parameters to `(void)`, and returns a placeholder so it compiles with
  `gcc -std=gnu11 -Wall -Werror` and the tests run (and fail) cleanly.
  A placeholder must never hang or crash the test run.

## The tests (`test_<name>.c`)

- Include `"ladder.h"` FIRST, then system headers, then `"<name>.h"`.
- Each test is a `static void test_xxx(void)` registered in `main` with
  `RUN_TEST(test_xxx, "describes the behavior in plain English")`; end
  `main` with `return ladder_done();`.
- Each test runs in its own process, in a fresh empty temporary directory
  that is the current directory. Create input files there with
  `ladder_write_file`; read results with `ladder_read_file`.
- Assertions: `ASSERT_EQ_INT`, `ASSERT_EQ_OCT` (shown in octal: use it for file modes), `ASSERT_TRUE`, `ASSERT_FALSE`,
  `ASSERT_EQ_STR`, `ASSERT_EQ_MEM`, `ASSERT_NULL`, `ASSERT_NOT_NULL`,
  `ASSERT_SYSCALL(call)` (must not return -1; reports errno by name),
  `ASSERT_ERRNO(call, ENOENT)` (must return -1 with that errno),
  `ASSERT_SAVED_SYSCALL(result, saved_errno, "text")` (a result saved
  before the test cleaned up must not be -1),
  `ASSERT_EQ_ERRNO(EAGAIN, err)` (error numbers a function returns, pthread
  style, compared as numbers and shown by name),
  `ASSERT_FILE_EQ(path, contents)`.
- After every test the harness reports leaked file descriptors and
  unreaped or still-running child processes as warnings, and in
  AddressSanitizer builds (`make sanitize`, the checker) leaked heap
  memory, found by LeakSanitizer. Tests must not leak or leave children
  themselves (a reference solution must run with zero warnings).
- A process the code under test forks that returns into the test
  instead of calling `_exit()` fails the test (kind `escaped`), and its
  failed assertions count too, so tests need no trap of their own for it.
- Order tests from the simplest case to the edge cases. Test error paths
  (the errno), resource hygiene (closing fds, reaping children) and the
  partial-I/O / EINTR realities where they belong to the lesson. 6-12
  tests per exercise.
- Tests must be deterministic and fast: no sleeps longer than 100 ms
  unless timing is the lesson; total runtime under 2 seconds on a laptop.
- Portable: they must pass with gcc on x86_64/aarch64 Linux (glibc) AND
  with tcc on riscv64 Linux 4.15 with musl. Avoid syscalls newer than
  Linux 4.15 (no `pidfd`, `close_range`, `copy_file_range`, `statx`,
  `io_uring`) and glibc-only extensions. No SysV IPC or POSIX message
  queues (not in the guest kernel). No network beyond loopback.

## The reference solution (`.meta/example.c`)

Idiomatic, clear, defensive C the way an experienced Linux programmer
writes it: checks every return value, handles partial reads/writes and
EINTR where relevant, closes what it opens, preserves `errno` across
cleanup. Must compile with `-std=gnu11 -Wall -Wextra -Werror` and run
clean under ASan/UBSan.

## README.md: the lesson

Each README is a short lesson in the style of a good lecture module: say
what is coming, explain one idea at a time with a picture of the call,
show a small complete program at work, then hand over the exercise and
recap. `exercises/copy-file/README.md` is the model.

```markdown
# <Title>

<One or two sentences: what you will build and why it matters.>

## In this lesson

<3-6 bullets: the ideas, in the order the sections teach them.>

## <One idea>            (two to five of these concept sections)

<Short paragraphs. Show each new call as a ```call diagram, right after
the paragraph that introduces it (see "Where a call stands" below), and
how data or processes connect as a ```flow diagram. One idea per section.>

## Demo: <what the program shows>

<One sentence on what the program does, then a ```c name.c block: a whole
program, 15-45 lines, lines at most 60 characters. It shows this lesson's
calls at work on a different task than the exercise, so it never solves
it. Then a numbered walk through the lines that matter. Then a ```console
block: compile it, run it, check the result, including one failure. The
output must be real: run the program on Linux and paste what it printed.
The program must also compile in the browser's guest with its `gcc` (a
wrapper for TinyCC, musl; `--guest` checks it), where the learner runs it
on the Example step; console output in lessons is from a normal Linux and
may differ slightly there (error wording, PIDs). Each `c name.c` name is
used once per lesson: the build writes the block to `demo/name.c`. Every
`$ ` line of a console block is one whole command (no continuation lines);
the page runs it in the terminal when the learner clicks it, in busybox
`sh`: use only programs and options the guest's busybox has (`--guest`
checks them against `command -v` and each applet's `--help`).>

## <One more idea>       (optional: what the demo leads to, e.g. error paths)

## Your turn

<The function signature(s) in a ```c block, then exactly what to
implement, including the error convention. Mention every behavior the
tests check, and end with a sentence on what the tests try.>

## Things to know

<2-5 bullets: details for the exercise not already taught above.>

## Summary

<3-6 bullets that restate the lesson's facts. Then one line pointing to the
next lesson, linked as [Title](#/ex/<slug>); the last lesson says so.>

## Useful man pages

`man 2 open`, ...
```

On the site each `man 2 open` in the Exercise step opens that page in the
terminal. The build fails if the site's Linux doesn't have the page.

Diagram blocks (rendered by `tools/diagrams.mjs`, plain text in the
download):

````markdown
```call
n = read(fd, buf, size)
n: bytes actually read; `0` at end of file, `-1` on error
fd: an open file descriptor
buf: where the bytes go
size: the most to read; never more than `buf` holds
```
````

The first line is the call; each other line labels a part of it (a whole
word that occurs in the call; labels may use `code` and **stress**). Keep
the call short, about 36 characters at most, so the labeled lines fit
beside the lesson. Label the result too. Split a call with many flags into
two diagrams (the call with `flags`, then the flags), as in write-message
and append-log.

Where a call stands: on the Learn step, from 1100 px wide, each call
diagram moves out of the text into Linux's column on the right (the page
keeps the README's order for phones and screen readers, where the call
stays in the text). Everything else stays in the text column: flow
diagrams, code, tables and console blocks.

- Put the ```` ```call ```` block right after the paragraph that
  introduces it, usually one that ends with a colon ("You open a file
  with `open`:"). The call then stands beside that paragraph's last line.
  After a list, a heading or a code block it starts below them instead.
- Calls never overlap: a call that would reach the one before it moves
  down, under it. A section never starts beside the calls of the one
  before: the next heading waits until they end. So a short section with
  two or three calls leaves a gap in the text. Give each call a few
  sentences of its own after it, or split the section.
- On the Example step the terminal fills Linux's column, so calls there
  stay in the text, on petrol like the console blocks.

````markdown
```flow
[source file] --read()--> [buf] --write()--> [destination file]
{kernel} <--system call-- [your program]
```
````

Each line is a row of `[boxes]` (or `{highlighted boxes}`) joined by
arrows: `-->`, `<--`, `<-->`, or with a label, `--label-->`. At most four
boxes in a row, with short text. Rows turn into columns on a narrow screen.

Lesson links (`#/ex/<slug>`) point at the website in the download.

Voice: American English, second person, short sentences. Code and
identifiers in backticks. Explain why, not just what: what the kernel
does, what goes wrong without the step. No sentences copied from other
courses or man pages.

## Checking

```bash
python3 tools/check_exercises.py <slug>            # host gcc + sanitizers
python3 tools/check_exercises.py --guest <slug>    # also the browser's RISC-V guest
```

The checker runs the reference solution and the untouched stub on the
host and (with `--guest`) in the guest. The stub must compile, finish,
fail at least one test, and make no test hang.

## Pitfalls we learned the hard way

The guest:
- Jobs run as user `student` (uid 1000), never root, with `ulimit -u 64`
  (so a test can make `fork` fail with `RLIMIT_NPROC`; skip such tests
  when `geteuid() == 0`), `-v 262144` and `-f 16384` (files above 8 MiB
  fail). stderr is merged into stdout. One CPU: races are almost never
  observed, so correctness must not depend on seeing one.
- Linux 4.15 restarts `fork()` when any signal arrives while it copies
  the process. A periodic timer or a signal loop started before the code
  under test forks can livelock in the slow browser guest. Make the first
  signal come well after the fork.
- The browser guest can stall for a moment. Avoid tight wall-clock upper
  bounds; lower bounds are safe.

The harness:
- `ASSERT_SYSCALL` and `ASSERT_ERRNO` set `errno` to 0 and then evaluate
  their argument: put the call inside the macro, not a saved result.
- fd-leak and zombie warnings never fail a test (and are only shown for
  tests that otherwise passed). If the lesson is "close what you open"
  or "reap your children", assert it explicitly: count the open
  descriptors (`/proc/self/fd` entries, or `fcntl(fd, F_GETFD)` over
  0..1023) before and after. Comparing only the lowest free descriptor
  misses a leak above it: a solution that closes its file but leaks a
  `dup()`ed copy leaves the lowest slot free.
  Compare with a helper called `lowest_free_fd()` or `count_open_fds()`,
  or with its value saved as `lowest_after` or `open_after`: the page then
  says in words that something is still open (`src/ui/format.js`).
- A failed assertion returns from the test function immediately, so
  close test-owned descriptors before asserting when you can.
- To make `mmap` fail, lower `RLIMIT_AS` to 0 in a forked child, call the
  code there and send the result back through a pipe (see
  shared-counter). A sanitizer that finds a problem while the limit is
  low cannot map memory for its report, and the process just ends; in a
  child, the test process can still say what happened.

Writing tests that catch real bugs:
- Write a few plausible wrong solutions and check the tests catch them
  (a missing `O_TRUNC`, a forgotten `close` of a pipe end, `exit` instead
  of `_exit` in a child, following symlinks, a wrong errno, an off-by-one
  at a buffer boundary).
- `exit` vs `_exit` in a child is only observable with a pending stdio
  buffer: `fopen` + `fputs` without flushing before the fork, then check
  that the text was written exactly once.
- Fresh `malloc` memory is often zeroed, so a missing `'\0'` can pass.
  Dirty the heap first. The guest's musl (mallocng) hands out never-used
  slots before freed ones, so "allocate, keep some, free the rest" can
  still leave the next block zeroed: for each size class the test will
  use, allocate about 32 blocks, fill them and free them all at once.
- Some hosts (uutils coreutils) raise a pipe to 1 MiB in `cat`, so
  "reads until EOF" tests should produce data with a shell `printf` loop
  rather than `cat bigfile`.
- `strerror` text differs between glibc and musl: compare with
  `strerror()` itself or with errno values, never with literal messages.
- musl decides at its first write whether `stdout` is a terminal, so a
  program's first line goes out at once even into a pipe or a file (glibc
  holds it back). An experiment that a lesson suggests has to come out as
  promised in the site's Linux and with glibc: try both.

