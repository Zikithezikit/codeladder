# Decode a Wait Status

Write `decode_status`: take the `int` that `waitpid` stores and say what really happened to the child. Did it exit (with which code), die from a signal (leaving a core dump or not), stop, or continue?

## In this lesson

- What `waitpid` stores in `status`, and why it isn't the exit code
- The two ways a child ends: it exits, or a signal kills it
- Core dumps, and how the status records one
- Children that stop and continue, and the options that report them
- Reading every case with the `W*` macros, never with bit masks

## What `waitpid` stores

In the last lesson you passed `&status` to `waitpid` and read the result with the `W*` macros. Now look at that `int` more closely.

```call
pid = waitpid(child, &status, opts)
pid: the child that changed state, or `-1` on error
child: which child to wait for
&status: where the kernel writes the wait status
opts: `0` waits for the end only; more on this below
```

When a child ends, the kernel keeps a short record of how it ended until the parent collects it. `waitpid` copies that record into `status`, packed into one integer:

```flow
[child calls `_exit(3)`] --> {kernel keeps `0x0300`} --waitpid()--> [parent's `status`]
```

So the status for `_exit(3)` isn't `3`. On Linux the low 16 bits of the status are laid out like this:

```text
bits 15-8      bit 7       bits 6-0
exit code      0           0              the child exited
0              core flag   signal number  a signal killed it
stop signal    0           0x7f           a signal stopped it
0xff           1           0x7f           SIGCONT resumed it (0xffff)
```

That layout is how Linux does it, not a promise. POSIX only promises a set of macros in `<sys/wait.h>`, and each one knows the layout for you. Your code should never shift or mask a status itself.

## Exited or killed

As the last lesson showed, a child ends in one of two ways. Either it chose to end, by calling `exit` or `_exit` or by returning from `main`, or a signal ended it from outside: `kill -9` from a terminal, a bad pointer that makes the kernel send `SIGSEGV`, an `abort()`. Each way has a test macro and an extract macro:

```call
code = WEXITSTATUS(status)
code: the exit code, `0` to `255`
status: use it only when `WIFEXITED(status)` is true
```

```call
sig = WTERMSIG(status)
sig: the number of the signal that killed the child
status: use it only when `WIFSIGNALED(status)` is true
```

The extract macros don't check anything. They just pull bits out. On a child killed by `SIGKILL`, `WEXITSTATUS` still returns a number (usually `0`), and that number means nothing. Always ask the test macro first.

Two more facts about exit codes:

- Only the low 8 bits reach the parent. A child that calls `exit(300)` is seen with code 44, because 300 - 256 = 44.
- The shell squeezes both cases into `$?`: an exit code stays as it is, and a signal becomes 128 plus the signal number. So `exit(137)` and a `SIGKILL` (9) both show up as `137` in the shell. In the status they're different: one is `WIFEXITED`, the other `WIFSIGNALED`.

## Core dumps

Some signals mean "this program is broken": `SIGSEGV` (a bad memory access), `SIGABRT` (what `abort()` raises), `SIGQUIT` (`Ctrl-\` in a terminal) and a few others. Their default action is to kill the process and also write a *core dump*, a file with the process's memory that a debugger can open later.

Whether a dump is really written depends on the machine: the `ulimit -c` size limit, the kernel's `/proc/sys/kernel/core_pattern` setting, and whether the process allows dumps at all. When one was written, the kernel sets bit 7 of the status, next to the signal number. `WCOREDUMP(status)` reads that bit. Like `WTERMSIG`, it only makes sense after `WIFSIGNALED` is true, and it returns nonzero when the bit is set, not necessarily `1`.

## Stopped and continued

A signal can also pause a process instead of ending it. `SIGSTOP` stops any process and can't be caught; Ctrl-Z in a terminal sends `SIGTSTP`, which stops a program unless the program catches or ignores it. `SIGCONT` makes a stopped process run again. That's how the shell's `fg` and `bg` work.

```flow
[running] --`SIGSTOP` or `SIGTSTP`--> [stopped] --`SIGCONT`--> [running]
[running] --`exit` or a fatal signal--> {ended}
```

A plain `waitpid(pid, &status, 0)` sleeps through all of that and only returns when the child has ended. To hear about the other changes, ask for them in `opts`:

```call
opts = WUNTRACED | WCONTINUED
opts: pass it as the last argument of `waitpid`
WUNTRACED: also return when the child stops
WCONTINUED: also return when `SIGCONT` resumes it
```

Use either flag alone or both. With `WUNTRACED`, a stopped child makes `WIFSTOPPED(status)` true, and `WSTOPSIG(status)` says which signal stopped it. With `WCONTINUED`, a child resumed by `SIGCONT` makes `WIFCONTINUED(status)` true. A continue carries no signal number or code: that one fact is all there is. A stopped or continued child hasn't ended, so you still have to wait for it again later.

## Demo: a status in hex

This program forks a child that ends the way you ask: `exit N` calls `_exit(N)`, and `signal N` raises signal `N`. The parent waits with `WUNTRACED`, prints the raw status in hex, then what the macros say about it.

```c rawstatus.c
/* rawstatus.c: let a child end one way, show the status. */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc != 3) {
        fprintf(stderr, "usage: rawstatus exit|signal N\n");
        return 2;
    }
    int n = atoi(argv[2]);

    pid_t pid = fork();
    if (pid == -1) {
        perror("rawstatus: fork");
        return 1;
    }
    if (pid == 0) {
        if (strcmp(argv[1], "signal") == 0)
            raise(n);
        _exit(n);
    }

    int status;
    if (waitpid(pid, &status, WUNTRACED) == -1) {
        perror("rawstatus: waitpid");
        return 1;
    }
    printf("status 0x%04x: ", status);
    if (WIFEXITED(status)) {
        printf("exited, code %d\n", WEXITSTATUS(status));
    } else if (WIFSIGNALED(status)) {
        printf("killed by signal %d\n", WTERMSIG(status));
    } else if (WIFSTOPPED(status)) {
        printf("stopped by signal %d\n", WSTOPSIG(status));
        kill(pid, SIGKILL);
        waitpid(pid, NULL, 0);
    }
    return 0;
}
```

1. In the child, `raise(n)` sends signal `n` to the child itself. If that signal kills or stops it, the next line never runs. If `raise` fails or the signal is ignored, the child goes on to `_exit(n)`.
2. `WUNTRACED` lets `waitpid` return when the child stops, not only when it ends. Without it, a child that stops itself would leave the parent waiting forever.
3. `%04x` prints the raw status in hex, so you can match it against the layout table above.
4. The `if` chain asks a test macro first and only then uses the matching extract macro.
5. A stopped child is still alive. The parent kills it, so it doesn't stay stopped forever, and waits once more to reap it.

Compile it and try each kind of ending:

```console
$ gcc -Wall -Wextra -o rawstatus rawstatus.c
$ ./rawstatus exit 3
status 0x0300: exited, code 3
$ ./rawstatus exit 300
status 0x2c00: exited, code 44
$ ./rawstatus exit 137
status 0x8900: exited, code 137
$ ./rawstatus signal 9
status 0x0009: killed by signal 9
$ ./rawstatus signal 19
status 0x137f: stopped by signal 19
$ ./rawstatus signal 6
status 0x0006: killed by signal 6
$ ./rawstatus signal 99
status 0x6300: exited, code 99
$ ./rawstatus exit; echo $?
usage: rawstatus exit|signal N
2
```

The exit code sits in the high byte (`0x03`, `0x2c`, `0x89`), and the signal in the low bits (`0x09`). Exit code 137 and signal 9 are now easy to tell apart. Signal 19 is `SIGSTOP` here, so the low byte is `0x7f` and `0x13` (19) sits above it. Signal numbers can differ between architectures, which is one more reason to use names like `SIGSTOP` in code.

For signal 6, `SIGABRT`, you may see `0x0086` on your own machine. Where a core dump gets written, the kernel also sets bit 7, and `0x80 | 6` is `0x86`. The Linux in this page writes none. Signal 99 doesn't exist: `raise` failed, and the child fell through to `_exit(99)`.

## Your turn

```c
enum child_state { CHILD_EXITED, CHILD_KILLED, CHILD_STOPPED, CHILD_CONTINUED };

struct child_status {
    enum child_state state;
    int exit_code;   /* CHILD_EXITED only, otherwise 0 */
    int signal;      /* CHILD_KILLED or CHILD_STOPPED only, otherwise 0 */
    int core_dumped; /* CHILD_KILLED only: 1 or 0, otherwise 0 */
};

int decode_status(int status, struct child_status *out);
```

- Fill `*out` using only the `W*` macros from `<sys/wait.h>`:
  - `WIFEXITED(status)`: the child exited. `state` is `CHILD_EXITED` and `exit_code` is `WEXITSTATUS(status)`.
  - `WIFSIGNALED(status)`: a signal killed it. `state` is `CHILD_KILLED`, `signal` is `WTERMSIG(status)`, and `core_dumped` is `1` if `WCOREDUMP(status)` is true, else `0`.
  - `WIFSTOPPED(status)`: a signal stopped it. `state` is `CHILD_STOPPED` and `signal` is `WSTOPSIG(status)`.
  - `WIFCONTINUED(status)`: `SIGCONT` resumed it. `state` is `CHILD_CONTINUED`.
- Set every field that does not apply to `0`.
- Return `0`. If `status` matches none of the four macros, return `-1` with `errno` set to `EINVAL` and leave `*out` unchanged.

The tests make real children exit (with codes 0, 3, 137, 255 and 300), kill themselves with `SIGKILL` and `SIGTERM`, call `abort()`, and stop and continue, then pass you the statuses `waitpid` reported. A few statuses are built by hand in the Linux layout instead: a stop by `SIGTSTP`, and the ones for core dumps, because whether a real core dump is written depends on the machine's settings. Last, they pass `-1` and check for `EINVAL` and an untouched `*out`.

## Things to know

- `-1` is what `waitpid` *returns* when it fails, never a status it stores. None of the four test macros is true for it, which is how you know to reject it.
- `*out` must stay exactly as it was on the error path, and the tests fill it with junk first to check. Work out the answer before you write anything through `out`.
- `WCOREDUMP` returns the raw flag bit (`0x80` on Linux), not `1`. Turn it into `1` or `0` yourself.
- The tests' `abort()` child turns core dumps off for itself, so a real `SIGABRT` status there has `core_dumped` equal to `0`.
- A `SIGTSTP` stop decodes exactly like a `SIGSTOP` stop; only the signal number differs.

## Summary

- `waitpid` stores a wait status, an `int` that packs how the child changed state. It is not the exit code.
- `WIFEXITED` plus `WEXITSTATUS` give the exit code, of which only the low 8 bits survive. `WIFSIGNALED` plus `WTERMSIG` give the signal that killed the child.
- Ask the test macro before the extract macro: the extract macros return numbers even when they mean nothing.
- `WCOREDUMP` tells you whether the kernel wrote a core dump, which depends on the machine's settings.
- Stops and continues are reported only with `WUNTRACED` and `WCONTINUED`, and read with `WIFSTOPPED`, `WSTOPSIG` and `WIFCONTINUED`.
- The bit layout is a Linux detail. Use the macros.

Next, [Run a Command](#/ex/run-command) forks a child, replaces it with another program, and turns its wait status into the number the shell puts in `$?`.

## Useful man pages

`man 2 waitpid`, `man 7 signal`, `man 3 abort`, `man 5 core`
