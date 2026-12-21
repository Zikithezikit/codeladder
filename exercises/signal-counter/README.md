# Count Signals

Write a signal handler that counts how many times `SIGUSR1` and `SIGUSR2` arrive. A handler can interrupt your program at any instruction, so even this tiny job has rules: how you install it, what it may touch, and what it may call.

## In this lesson

- What a signal is, where signals come from, and what they do by default
- Installing a handler with `sigaction`, and keeping the old disposition
- What a handler may do: `volatile sig_atomic_t` and async-signal-safe calls
- System calls interrupted by a signal: `EINTR` and `SA_RESTART`
- Blocked and pending signals, and why standard signals do not queue

## What a signal is

A signal is a short notice that the kernel delivers to a process: "something happened". It carries just a number, and it can arrive at any moment. `kill -l` lists them all; only a handful matter in everyday programs:

- `SIGINT`: you pressed Ctrl-C in the terminal.
- `SIGTERM`: a polite request to clean up and end. The `kill` command sends it unless you name another signal.
- `SIGKILL` (9): ends the process at once. It cannot be caught, blocked or ignored.
- `SIGSEGV`: the program touched memory it does not own. `SIGCHLD`: a child ended. `SIGPIPE`: you wrote to a pipe nobody reads.
- `SIGUSR1` and `SIGUSR2`: no fixed meaning. Programs give them their own, like "print a status report".

Signals come from many places: the terminal driver, the memory hardware, the kernel itself, or another process. Wherever they start, it is always the kernel that delivers them:

```flow
[terminal: Ctrl-C] --SIGINT--> {kernel} --delivers--> [your process]
[another process] --kill()--> {kernel}
```

A program sends one with `kill`:

```call
r = kill(pid, sig)
r: `0` on success, `-1` with `errno` set
pid: the process to signal
sig: the signal number, like `SIGUSR1`; `0` only checks that `pid` exists
```

Note the order: the process first, the signal second, the reverse of the `kill` command. Unless you are root, you may only signal processes of your own user (otherwise `EPERM`). `raise(sig)` sends a signal to the calling process itself.

If a process does nothing about a signal, the **default action** applies. For most signals, including `SIGUSR1` and `SIGUSR2`, that action is to end the process. A few also write a core dump (`SIGSEGV`), a few are ignored (`SIGCHLD`), and a few stop or continue the process. You saw the result in [Decode a Wait Status](#/ex/decode-status): a status where `WIFSIGNALED` is true, or `128` plus the signal number in the shell's `$?`.

## Installing a handler

What a process does with a signal is called its **disposition**. There are three choices: the default action (`SIG_DFL`), ignore it (`SIG_IGN`), or run a function of yours, a **handler**. A handler takes the signal number and returns nothing: `void on_signal(int sig)`. When the signal arrives, the kernel stops the program wherever it is, runs the handler, and then lets the program carry on from the same spot:

```flow
[main program runs] --signal arrives--> [handler runs] --handler returns--> [main program goes on]
```

You set the disposition with `sigaction`:

```call
r = sigaction(sig, &sa, &old)
r: `0` on success, `-1` with `errno` set
sig: which signal to change
&sa: the new disposition; `NULL` only asks
&old: receives the disposition it had; may be `NULL`
```

The `struct sigaction` has three fields that matter here. Clear the whole struct with `memset` first, then fill them in:

```c
sa.sa_handler = on_signal;   /* or SIG_IGN, or SIG_DFL */
sigemptyset(&sa.sa_mask);    /* signals to block during the handler */
sa.sa_flags = SA_RESTART;    /* options, combined with | */
```

The third argument is how you put things back later. Save the old disposition when you install yours, and pass it as the new one when you are done: `sigaction(sig, &old, NULL)`. That restores exactly what was there, whether it was the default, `SIG_IGN`, or someone else's handler.

There is also an older call, `signal(sig, handler)`. Prefer `sigaction`. What `signal` does differs between systems (some reset the handler to the default after one delivery), and it cannot set flags or the mask.

## What a handler may do

A handler can run between any two instructions of your program, even in the middle of `printf` or `malloc`. If the handler then calls `printf` itself, it finds that function's buffers half updated. So a handler may only call **async-signal-safe** functions, the short list in `man 7 signal-safety`. `write` and `_exit` are on it; `printf`, `malloc` and `exit` are not. A safe function can still change `errno`, so a handler that calls one saves `errno` first and puts it back before it returns.

The safest handler just changes a variable, and that variable needs a special type: `volatile sig_atomic_t`.

- `volatile` makes the compiler read the variable from memory every time. Without it, the compiler may keep a copy in a register, and the rest of the program never sees the handler's change.
- `sig_atomic_t` is an integer type that a signal cannot interrupt halfway through a read or a write.

While a handler runs, the kernel blocks its own signal, so a second `SIGUSR1` cannot interrupt the `SIGUSR1` handler. It waits until the handler returns. `sa_mask` lists other signals to hold off during the handler as well.

## Interrupted system calls

Signals often arrive while a program sleeps in a system call: a `read` from an empty pipe, a `write` to a full one, a `waitpid` for a child that is still running. The kernel wakes the call to run the handler. What happens after the handler returns depends on `SA_RESTART`:

```flow
[read() sleeps] --SIGUSR1--> [handler runs] --no SA_RESTART--> [read returns `-1`, `EINTR`]
[read() sleeps] --SIGUSR1--> [handler runs] --SA_RESTART--> [read() sleeps again]
```

Without the flag, the call fails with `errno` set to `EINTR`, and every caller must notice and try again. With it, the kernel restarts the call for you. Some calls, like `poll` and `nanosleep`, are never restarted, flag or not.

## Demo: what a signal does to a waiting read

This program installs a handler for `SIGUSR1`, then sleeps in `read` on standard input. Give it `-r` and the handler gets `SA_RESTART`.

```c nap.c
/* nap.c: wait for input and show what a signal does. */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static volatile sig_atomic_t got_signal;

static void on_signal(int sig) {
    static const char msg[] = "handler: signal arrived\n";
    int saved = errno;
    ssize_t r = write(2, msg, sizeof msg - 1);
    (void)r;
    got_signal = sig;
    errno = saved;
}

int main(int argc, char *argv[]) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_signal;
    sigemptyset(&sa.sa_mask);
    if (argc > 1 && strcmp(argv[1], "-r") == 0)
        sa.sa_flags = SA_RESTART;
    if (sigaction(SIGUSR1, &sa, NULL) == -1) {
        perror("nap: sigaction");
        return 1;
    }

    char buf[64];
    ssize_t n = read(0, buf, sizeof buf);
    if (n == -1)
        perror("nap: read");
    else
        printf("read returned %zd\n", n);
    printf("got_signal = %d\n", (int)got_signal);
    return 0;
}
```

1. `got_signal` is the one variable the handler and `main` share, so it is `static volatile sig_atomic_t`.
2. The handler reports with `write`, never `printf`, and saves and restores `errno` around it. Then it records which signal came. The `(void)r` only tells the compiler the result is ignored on purpose.
3. In `main`, the struct is cleared, the handler and an empty mask are filled in, and `sa_flags` stays `0` unless you pass `-r`.
4. The third argument of `sigaction` is `NULL`: this program never restores the old disposition.
5. `read` sleeps until input arrives. When it returns `-1`, `perror` shows why.

To send the signal, the session below uses `timeout -s USR1 1`, which runs a command and sends it `SIGUSR1` after one second. `sleep 2 |` gives the program a pipe that stays empty for two seconds and then closes:

```console
$ gcc -Wall -Wextra -o nap nap.c
$ kill -l USR1 USR2
10
12
$ echo hello | ./nap
read returned 6
got_signal = 0
$ sleep 2 | timeout -s USR1 1 ./nap
handler: signal arrived
nap: read: Interrupted system call
got_signal = 10
$ sleep 2 | timeout -s USR1 1 ./nap -r
handler: signal arrived
read returned 0
got_signal = 10
$ sleep 2 | timeout -s USR2 1 ./nap
User defined signal 2
$ echo $?
140
```

Without `-r`, the handler ran and then `read` failed with `EINTR` after one second. With `-r`, the handler ran just the same, but `read` went back to sleep and returned `0` a second later, when `sleep` ended and closed the pipe. The last run sends `SIGUSR2`, which has no handler: its default action ended the program before it could print anything (the shell printed the signal's name), and `140` is `128 + 12`. (This `timeout` passes that status on; GNU `timeout` reports `124` instead unless you add `--preserve-status`.) Signal numbers can differ between architectures, so use the names in code.

## Blocked and pending signals

Sometimes a signal must wait, for example while you update data the handler also uses. Each process has a **signal mask**, the set of signals it blocks for now. A blocked signal is not lost: it stays **pending** until the mask lets it through.

```call
r = sigprocmask(how, &set, &old)
r: `0` on success, `-1` with `errno` set
how: `SIG_BLOCK`, `SIG_UNBLOCK` or `SIG_SETMASK`
&set: the signals to add, remove, or use as the mask
&old: receives the mask before the change
```

Build `set` with `sigemptyset` and `sigaddset`. To unblock, pass the saved `old` back with `SIG_SETMASK`.

The pending set holds one bit per signal, not a counter. Send `SIGUSR1` three times while it is blocked, and the bit is simply set three times:

```flow
[`raise(SIGUSR1)` 3 times, blocked] --> {pending bit: 1} --unblock--> [handler runs once]
```

So standard signals **do not queue**. A signal sent again before the first one is delivered changes nothing. A counter counts deliveries, never the number of `kill` calls. A signal a process sends itself with `raise` or `kill` is delivered before that call returns, unless it is blocked; then it waits, pending, until `sigprocmask` unblocks it.

## Your turn

```c
int start_counting(void);
int signal_count(int sig);
int stop_counting(void);
```

`start_counting` installs one handler for both `SIGUSR1` and `SIGUSR2` with `sigaction`:

- The handler adds one to the counter of the signal it received (its `int` argument says which) and does nothing else.
- Keep the counters in `static volatile sig_atomic_t` variables. Set both to `0` in `start_counting`.
- Set `sa_flags` to `SA_RESTART`, and start from an empty `sa_mask` (`sigemptyset`).
- Save the dispositions the two signals had before (the third argument of `sigaction`).
- Return `0`, or `-1` with `errno` set by `sigaction`. If the second `sigaction` fails, put the first signal back the way it was, so neither disposition is changed.

`signal_count(sig)` returns the count for `SIGUSR1` or `SIGUSR2`: how many times that signal was delivered since the last `start_counting`. For any other signal it returns `-1` and sets `errno` to `EINVAL`.

`stop_counting` gives both signals back their saved dispositions. The counts keep their values. Return `0`, or `-1` with `errno` set by `sigaction`.

The tests send signals with `raise`, from a child process with `kill`, and while the signal is blocked. They check that both counts start at `0` and are reset by each `start_counting`, that 100 signals in a row are all counted, that a `read` interrupted by a counted signal goes on, that a signal that was ignored before is ignored again after `stop_counting`, and that `SIGTERM` and `0` give `EINVAL`.

## Things to know

- A handler gets nothing but the signal number, so the counters must live at file scope. So must the two saved `struct sigaction`s: `stop_counting` needs them long after `start_counting` returned.
- On the rollback path, restoring `SIGUSR1` is one more `sigaction` call, and it may change `errno`. Save `errno` before it and put it back, so the caller sees why the install failed.
- A signal sent three times while blocked counts as one. The test with a child that sends `SIGUSR2` five times gets five only because it waits for each delivery before the next `kill`.
- The tests read the dispositions back with `sigaction(sig, NULL, &now)` to check your handler, its `SA_RESTART`, and what `stop_counting` restored.

## Summary

- A signal is a small, asynchronous notice from the kernel. Without a handler, most signals end the process. `SIGKILL` cannot be caught.
- `sigaction` installs a handler. Its third argument saves the old disposition, so you can put it back exactly.
- A handler may only call async-signal-safe functions. The safest one just changes a `volatile sig_atomic_t` variable.
- A signal interrupts a sleeping system call. Without `SA_RESTART` the call fails with `EINTR`; with it, the kernel restarts it.
- Blocked signals wait as pending, one bit per signal: standard signals do not queue.

Next, [Read with a Timeout](#/ex/read-with-timeout) waits for data with `poll`, a call that is never restarted after a signal handler, even with `SA_RESTART`.

## Useful man pages

`man 2 sigaction`, `man 7 signal`, `man 7 signal-safety`, `man 2 sigprocmask`, `man 2 kill`, `man 3 raise`
