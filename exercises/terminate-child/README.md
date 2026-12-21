# Terminate a Child

Write `terminate_child`, which stops a child process the polite way first and the hard way only if it has to. Service managers, shells and test runners all do this: ask with `SIGTERM`, give the process a little time, then end it with `SIGKILL`.

## In this lesson

- `SIGTERM` asks a process to stop; `SIGKILL` stops it whether it agrees or not
- Sending a signal with `kill`, and the `pid` values that reach far more than one process
- Why a pid is only safe to signal until you reap the child, and how `waitpid(..., WNOHANG)` checks that
- Waiting with a deadline: poll, sleep a little, look at the clock
- A demo that ends a child both ways and shows what each one leaves behind

## Asking and forcing

A process can end because of a signal. Two signals exist mainly for that, and they work very differently.

`SIGTERM` is a request. Its default action ends the process, but the process may install a handler for it. The handler is the program's chance to clean up: finish writing a file, delete temporary files, stop its own children, and then exit. A process may also ignore `SIGTERM` completely. Your `kill` succeeds either way; you just cannot tell from it whether the request was honored.

`SIGKILL` is not a request. It cannot be caught, blocked or ignored (neither can `SIGSTOP`). The kernel ends the process without running a single line of its code, so nothing gets cleaned up. That is why `SIGKILL` comes second: use it only when the polite way has failed.

```call
r = kill(pid, sig)
r: `0` if the signal was sent, `-1` with `errno` set
pid: who gets it: one process when positive
sig: `SIGTERM` to ask, `SIGKILL` to force
```

You can see the difference afterward in the wait status. A child that handled `SIGTERM` and called `_exit(0)` shows `WIFEXITED`, with its own exit code. A child that the signal ended shows `WIFSIGNALED`, and `WTERMSIG` names the signal.

## Who `kill` reaches

Only a positive `pid` means "this one process". The other values are broadcasts:

- `kill(0, sig)` signals every process in your own process group, which includes you.
- `kill(-pgid, sig)` signals every process in group `pgid`.
- `kill(-1, sig)` signals every process you have permission to signal, except `init` and yourself.

So a function that takes a pid from its caller and passes it straight to `kill` is dangerous. A `-1` that got there by mistake can end every program you run, your shell included, and a `0` ends your own process group. Check that the pid is positive before it gets anywhere near `kill`.

## A pid is only yours until you reap it

A pid is just a number, and the kernel reuses numbers. Here is a child's life, seen from its parent:

```flow
[running] --exits or is killed--> [zombie: pid still taken] --waitpid()--> [pid free for anyone]
```

While the child runs, and while it is a zombie, its pid cannot go to anyone else. Signaling a zombie is harmless: `kill` succeeds and nothing happens. Once you reap it, though, the number is free. Soon an unrelated process may get it, and a `SIGTERM` meant for your old child would land on that stranger.

So before you send anything, ask the kernel whether this pid is still your unreaped child, without waiting:

```call
r = waitpid(pid, &st, WNOHANG)
r: `0` still running; `pid`: ended and reaped; `-1`: error
pid: the one child to check
st: receives the wait status when `r` is `pid`
WNOHANG: answer at once instead of blocking
```

There are three answers. `0` means the child exists and is still running: it is safe to signal. `pid` means it had already ended: you just reaped it and there is nothing left to stop. `-1` with `ECHILD` means it is not your child, or it was already waited for: do not touch it.

Pass the child's own pid, never `-1`. `waitpid(-1, ...)` reaps *any* child, and the caller's other children are not yours to collect.

## Waiting with a deadline

After `SIGTERM`, you want to wait for the child, but not forever: it may ignore the request. A blocking `waitpid` has no timeout, so you build one from a loop:

```flow
[`SIGTERM` sent] --> [`waitpid` with `WNOHANG`] --gone--> {done}
[still running, time left] --sleep ~10 ms--> [`waitpid` with `WNOHANG`]
[still running, time up] --`SIGKILL`--> [blocking `waitpid`] --> {done}
```

Each check costs almost nothing, and a sleep of a few milliseconds between checks keeps the loop from burning the CPU. `nanosleep` takes a `struct timespec` with seconds and nanoseconds.

Do not just sleep the whole grace period in one go. A child that exits after 5 ms would still cost the caller the full time. And do not count loop rounds to measure time: sleeps can run long, and a signal can wake one early. Instead, as in [Read with a Timeout](#/ex/read-with-timeout), read `clock_gettime(CLOCK_MONOTONIC, ...)` once to set a deadline, and compare it with the clock on every round. `CLOCK_MONOTONIC` only moves forward, unlike the time of day, which can jump when someone sets the clock.

## Demo: ask a child to stop, or force it

This program creates a work file, starts a child that "works" forever, and stops it with `SIGTERM`, or with `SIGKILL` if you pass `kill`. The child's `SIGTERM` handler deletes the work file, so you can see afterward whether it got to clean up.

```c stopper.c
/* stopper.c: end a child with SIGTERM or SIGKILL. */
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

static void on_term(int sig) {
    (void)sig;
    unlink("work.tmp");      /* async-signal-safe */
    _exit(3);
}

int main(int argc, char *argv[]) {
    int sig = SIGTERM, st;
    if (argc > 1 && strcmp(argv[1], "kill") == 0)
        sig = SIGKILL;

    close(open("work.tmp", O_WRONLY | O_CREAT, 0644));
    struct sigaction sa = { .sa_handler = on_term };
    sigaction(SIGTERM, &sa, NULL);   /* fork copies it */
    pid_t pid = fork();
    if (pid == -1) {
        perror("stopper: fork");
        return 1;
    }
    if (pid == 0)
        for (;;)
            pause();         /* the child's "work" */

    if (waitpid(pid, &st, WNOHANG) == 0)
        printf("child %d is running\n", (int)pid);
    kill(pid, sig);
    waitpid(pid, &st, 0);
    if (WIFEXITED(st))
        printf("exited with status %d\n", WEXITSTATUS(st));
    else
        printf("killed by signal %d (%s)\n", WTERMSIG(st),
               strsignal(WTERMSIG(st)));
    if (waitpid(pid, &st, WNOHANG) == -1)
        printf("waitpid again: %s\n", strerror(errno));
    return 0;
}
```

1. `on_term` is the cleanup handler. It may only use async-signal-safe calls, and `unlink` and `_exit` both are. It exits with status `3`, so the parent can tell a clean exit from a death by signal.
2. The handler is installed *before* `fork`. The child gets a copy of it, so there is no moment in which a fast `SIGTERM` could find the child without its handler. (The parent keeps the handler too; nobody signals the parent here.)
3. If `fork` fails, the program stops at once. Going on with a `pid` of `-1` would end in `kill(-1, sig)`, which signals every process you are allowed to signal.
4. The child just calls `pause` in a loop, standing in for real work. Only a signal can end it.
5. `waitpid` with `WNOHANG` returns `0`: the child is alive and unreaped, so its pid is safe to signal.
6. `kill` sends the chosen signal, and a blocking `waitpid` reaps the child. The status macros tell an exit from a signal.
7. The last `waitpid` asks about the same pid again. The child is reaped, so the pid is no longer yours, and the call fails with `ECHILD`.

Compile it, stop a child each way, and check for the work file after each run:

```console
$ gcc -std=gnu11 -Wall -Wextra -Werror -o stopper stopper.c
$ ./stopper
child 33658 is running
exited with status 3
waitpid again: No child processes
$ ls work.tmp
ls: cannot access 'work.tmp': No such file or directory
$ ./stopper kill
child 33661 is running
killed by signal 9 (Killed)
waitpid again: No child processes
$ ls work.tmp
work.tmp
```

With `SIGTERM`, the handler ran: the child exited with its own status and the file is gone. With `SIGKILL`, the child died without running a line of its code, and the work file was left behind. That is the price of going straight to `SIGKILL`.

## Your turn

```c
int terminate_child(pid_t pid, int grace_ms, int *status);
```

1. If `pid` is not positive, fail with `EINVAL` and send nothing.
2. Call `waitpid(pid, &st, WNOHANG)` before sending anything. If it fails (`ECHILD`: not your child, or already waited for), return `-1` without sending a signal. If it returns `pid`, the child had already ended: you just reaped it, and you are done.
3. Send `SIGTERM` with `kill`.
4. Wait up to `grace_ms` milliseconds for the child to end. Check with `waitpid(..., WNOHANG)`, sleep a few milliseconds with `nanosleep`, and repeat until the child is reaped or the time is over. Return as soon as the child is gone.
5. If it is still running, send `SIGKILL` and wait for it with a blocking `waitpid`. With a `grace_ms` of `0`, that happens at once.

Always wait for `pid` itself, never for `-1` (any child): the caller's other children are not yours to reap. If `status` is not `NULL`, store the child's wait status in `*status`; `NULL` is allowed. Return `0` if the child ended without `SIGKILL` (including a child that had already exited), `1` if you had to send `SIGKILL`, and `-1` with `errno` set on failure. Retry `waitpid` when it fails with `EINTR`.

The tests use children that die of `SIGTERM`, that catch it and take 200 ms to clean up and exit, that ignore it, and that have already exited. They check the return value, the status, how long the call took (loosely), that no child is left behind, that another child is left alone, and the errors for a pid that is not a child, for a child already waited for, for pid `0` and for a negative pid.

## Things to know

- A child that ignores `SIGTERM` is not rare: a program may set it to `SIG_IGN`, and an ignored signal stays ignored across `exec`. That is the case the `SIGKILL` step is for.
- A child that handles `SIGTERM` may need a while to clean up. The tests give one 200 ms with a 3 second grace period, and expect a normal exit with code `0` and a return value of `0`, not `SIGKILL`.
- `nanosleep` can return early when a signal interrupts it. That is fine here: the loop checks the clock anyway, so an early wake-up just means one more round.
- Another way to wait with a timeout is to block `SIGCHLD` and use `sigtimedwait`. Polling every few milliseconds is simpler, and good enough here.

## Summary

- `SIGTERM` asks a process to end and lets it clean up; it can be caught or ignored. `SIGKILL` cannot be caught, blocked or ignored, and skips all cleanup.
- `kill` with a pid of `0` or below signals whole groups of processes. Only pass it a positive pid.
- A child's pid stays yours until you reap it. `waitpid(pid, ..., WNOHANG)` tells you whether it is still running (`0`), just reaped (`pid`), or not yours (`-1`, `ECHILD`).
- Wait for one specific pid, never `-1`, so you do not reap children that belong to other code.
- To wait with a deadline, poll with `WNOHANG`, sleep a few milliseconds between checks, and measure time with `CLOCK_MONOTONIC`.

This was the last lesson on signals. Next, [Sum an Array with Threads](#/ex/parallel-sum) starts threads that share one process.

## Useful man pages

`man 2 kill`, `man 2 waitpid`, `man 7 signal`, `man 2 nanosleep`, `man 2 clock_gettime`
