# Wait for a Child

Write `wait_for_child` and `poll_child`: wait for one specific child process with `waitpid`, find out how it ended, and check on it without blocking. This is the other half of `fork`: every child you start, you also collect.

## In this lesson

- How a process ends, and the exit status it leaves behind
- Zombies: why a finished child still takes up a slot
- `waitpid`: wait for one particular child and collect it
- Reading the `status` with the `W*` macros, and the shell's `128 + signal` rule
- `WNOHANG`: ask whether a child has ended without blocking
- What to do when a signal interrupts the wait

## How a process ends

A process ends in one of two ways. It finishes on its own, by returning from `main` or calling `exit` or `_exit`, or a signal kills it: `SIGTERM` from `kill`, say, or `SIGSEGV` after a bad pointer.

When it finishes on its own, it leaves a small number behind: its **exit status**. By convention `0` means success and anything else means failure; what each nonzero value means is up to the program (`grep` uses `1` for "no match" and `2` for a real error). The shell keeps the last command's exit status in `$?`.

Only the low 8 bits of the number survive, so the parent sees a value from 0 to 255. `exit(256)` looks exactly like `exit(0)`.

## Zombies

The exit status is meant for the parent, which may be busy when the child ends, so the kernel can't throw the child away yet. It frees the child's memory and closes its files, but keeps a tiny record: the process ID and how the process ended. A process in that state is a **zombie**. `ps -o pid,stat,args` shows it with state `Z`, and most desktop systems add the word `<defunct>`.

```flow
[parent] --fork()--> [child runs] --_exit(3)--> {zombie: pid + status}
{zombie: pid + status} --waitpid()--> [parent gets 3, zombie gone]
```

The record stays until the parent collects it with a wait call, which is called **reaping** the child. Each zombie still holds a process ID, and the number of processes a user may have is limited: a program that forks in a loop and never waits fills that limit with zombies, and then `fork` starts failing.

## Waiting for one child

```call
r = waitpid(pid, &status, 0)
r: the pid of the child that ended, or `-1` with `errno` set
pid: which child to wait for; `-1` means any child
status: where the kernel writes how the child ended
0: no options: block until the child ends
```

`waitpid` puts the parent to sleep until that child has ended. If the child is already a zombie, it returns at once. Either way, it hands over the status and removes the zombie. Pass `NULL` instead of `&status` when you don't care how the child ended.

`wait(&status)` is the short form of `waitpid(-1, &status, 0)`: it takes *any* child that has ended. That's fine with one child. With several, it may collect a different child than the one you meant, and that child's status is then gone for whoever wanted it. To wait for one particular child, pass its pid.

A pid can be collected only once. If `pid` isn't your child at all, or you've already waited for it, `waitpid` fails with `ECHILD`. After the wait, the pid is no longer yours: the kernel may give the same number to a new process later.

## Reading the status

`status` isn't the exit code. It's one `int` that packs several facts together, and you read it with macros from `<sys/wait.h>`:

```flow
[status] --WIFEXITED--> [WEXITSTATUS(status): 0-255]
[status] --WIFSIGNALED--> [WTERMSIG(status): the signal]
```

Ask the question first, then read the answer. `WIFEXITED(status)` is true when the child exited on its own; only then does `WEXITSTATUS(status)` mean something. `WIFSIGNALED(status)` is true when a signal killed it, and `WTERMSIG(status)` gives the signal's number.

The shell squeezes both cases into the single number in `$?`. An exit code stays as it is, and death by a signal becomes `128` plus the signal's number. A command killed by `SIGTERM` (15) gives `143`, and one killed by `SIGKILL` (9) gives `137`.

## Checking without blocking

Sometimes the parent has other work and only wants to know whether the child is done yet. The `WNOHANG` option turns the wait into a quick question:

```call
r = waitpid(pid, &status, WNOHANG)
r: the pid if it ended, `0` if it still runs, `-1` on error
status: filled in only when `r` is the pid
WNOHANG: answer at once; never block
```

A return value of `0` isn't an error: the child exists and is still running, and `status` wasn't touched. When the child has ended, the call collects it just like a blocking wait. Calling it in a tight loop works, but burns CPU while nothing happens: use it to *check*, and a blocking wait to *wait*.

## Demo: a parent that keeps busy while its child naps

This program forks a child that sleeps for the number of seconds given on the command line and then exits with that number. While the child sleeps, the parent prints a dot four times a second. A negative number makes the child die from a signal instead.

```c nap.c
/* nap.c: a child naps; the parent prints dots meanwhile. */
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    int secs = argc > 1 ? atoi(argv[1]) : 1;

    pid_t pid = fork();
    if (pid == -1) {
        perror("nap: fork");
        return 1;
    }
    if (pid == 0) {                 /* the child */
        if (secs < 0)
            raise(SIGTERM);         /* die from a signal */
        sleep(secs);
        _exit(secs);                /* its exit status */
    }

    int status;
    pid_t r;
    while ((r = waitpid(pid, &status, WNOHANG)) == 0) {
        putchar('.');               /* still napping */
        fflush(stdout);
        usleep(250000);
    }
    if (r == -1) {
        perror("nap: waitpid");
        return 1;
    }
    printf("\nchild %d ", (int)r);
    if (WIFEXITED(status))
        printf("exited with %d\n", WEXITSTATUS(status));
    else if (WIFSIGNALED(status))
        printf("killed by signal %d\n", WTERMSIG(status));
    return 0;
}
```

1. The child ends with `_exit(secs)`, so its exit status is the number of seconds it slept. With a negative argument it sends itself `SIGTERM`, whose default action ends the process.
2. The parent's loop gets `0` from `waitpid` for as long as the child runs. Each time, it prints a dot and sleeps a quarter of a second, so the polling costs almost no CPU.
3. The loop ends when `waitpid` returns the child's pid, or `-1` on an error. Once the pid comes back, the child has been reaped and `status` holds its story.
4. `WIFEXITED` and `WIFSIGNALED` decide which question to ask next, and `WEXITSTATUS` or `WTERMSIG` gives the answer.

Compile it, let a child nap for two seconds, then for none, then let one die from a signal. The dots and the pids will differ on your machine:

```console
$ gcc -std=gnu11 -Wall -Wextra -o nap nap.c
$ ./nap 2
........
child 17321 exited with 2
$ ./nap 0
.
child 17396 exited with 0
$ ./nap -1
.
child 17411 killed by signal 15
$ kill -l 15
TERM
```

Even `./nap 0` printed a dot: the parent's first question can arrive before the child has even started. The killed child left no exit code at all, only a signal number, which `kill -l` turns back into a name.

## When a signal interrupts the wait

A blocking `waitpid` can end early for a reason that has nothing to do with the child. If the parent catches a signal while it waits, and the handler was installed without the `SA_RESTART` flag, the kernel runs the handler and then makes `waitpid` return `-1` with `errno` set to `EINTR`.

```flow
[waitpid blocks] --a signal handler runs--> [-1, errno EINTR] --call it again--> [waitpid blocks]
```

`EINTR` doesn't mean the child has ended or that anything is wrong: the child is still there, waiting to be collected. Call `waitpid` again with the same arguments. Every other error is real and should be passed on.

## Your turn

```c
int wait_for_child(pid_t pid);
int poll_child(pid_t pid, int *result);
```

`wait_for_child`:

- Block until the child `pid` has ended, with `waitpid(pid, &status, 0)`.
- Return its exit code (`WEXITSTATUS`) if it exited normally (`WIFEXITED`). If a signal killed it (`WIFSIGNALED`), return `128 + WTERMSIG(status)`, the number the shell puts in `$?`.
- Wait for that child only, even if other children have already ended.
- If `waitpid` fails with `EINTR` (a signal arrived while you were waiting), call it again.
- On any other failure return `-1` with `errno` set by `waitpid`: `ECHILD` when `pid` is not your child or has already been waited for.

`poll_child`:

- Check whether the child has ended without blocking, with `waitpid(pid, &status, WNOHANG)`.
- If it has ended, store the same value `wait_for_child` would return in `*result` and return `1`. The child is now waited for.
- If it is still running, `waitpid` returns `0`: leave `*result` alone and return `0`.
- On failure return `-1` with `errno` set by `waitpid`, and leave `*result` alone.

The tests try exit codes 0, 1, 42 and 255, children killed by `SIGKILL` and `SIGTERM`, a child that ended earlier and must be left for later, your own parent and an already-collected child (both `ECHILD`), a timer that interrupts the wait every 10 ms, and `poll_child` on a child that is still running, one that has ended, and a process that is not your child.

## Things to know

- In the "given child only" test, another child has already ended when you start waiting. `waitpid(-1, ...)` or `wait(...)` may collect that one instead and return its exit code.
- The `EINTR` test fires a `SIGALRM` handler without `SA_RESTART` every 10 ms, so one `waitpid` call is almost sure to be interrupted.
- When `waitpid` with `WNOHANG` returns `0`, `status` holds nothing: don't decode it.
- Both functions turn a status into the same number, so one small helper that does it saves writing the rules twice.
- The tests' harness reports any child you leave unreaped. After `poll_child` returns `1`, the tests check that the child is really gone: waiting for it again must fail with `ECHILD`.

## Summary

- A process ends by exiting, with a status of 0-255, or by a signal. Only the low 8 bits of an exit code reach the parent.
- Until its parent waits for it, an ended child is a zombie: a pid and a status, kept by the kernel. Too many zombies and `fork` fails.
- `waitpid(pid, &status, 0)` blocks until that one child ends, then collects it. `wait` and `waitpid(-1, ...)` take any child.
- Read `status` only with the macros: `WIFEXITED` then `WEXITSTATUS`, or `WIFSIGNALED` then `WTERMSIG`. The shell reports a signal as `128 + signal`.
- `WNOHANG` returns `0` while the child runs. `ECHILD` means not your child, or already collected. `EINTR` means try again.

Next, [Decode a Wait Status](#/ex/decode-status) reads every case a status can hold: exits, signals, core dumps, stops and continues.

## Useful man pages

`man 2 waitpid`, `man 2 wait`, `man 2 _exit`, `man 7 signal`
