# Writing an exercise

Every exercise teaches one idea of the Linux system-call API through a
small C function the student implements. `exercises/copy-file/` is the
reference: read all its files before writing a new one.

```
exercises/<slug>/
  README.md             instructions shown on the site and in the download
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

## README.md

```markdown
# <Title>

<One or two sentences: what you will build and why it matters.>

## Instructions

<The function signature(s) in a ```c block, then exactly what to implement,
including the error convention. Mention every behavior the tests check.>

## Things to know

<3-6 bullets: the Linux facts and pitfalls this exercise is about.>

## Useful man pages

`man 2 open`, ...
```

American English, second person, short sentences. Code and identifiers
in backticks.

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

