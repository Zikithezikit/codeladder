# Read with a Timeout

Write `read_with_timeout`: a `read` that gives up when no data arrives in time. Every program that talks to another process or the network needs this, and doing it right means dealing with signals that interrupt the wait.

## In this lesson

- Why a plain `read` can wait forever, and the old `alarm` trick
- Waiting for a descriptor with `poll`
- What "readable" means: data, end of file, or a bad descriptor
- Measuring time with `CLOCK_MONOTONIC`
- Signals that cut the wait short, and how to wait only for the time that is left

## Reads that wait forever

A `read` from a pipe, a terminal or a socket blocks until data arrives. If the other side never writes and never closes, the call never returns. There is no timeout argument to `read`.

The classic workaround uses a signal. You install a handler for `SIGALRM` **without** `SA_RESTART`, call `alarm(seconds)`, and then `read`. If the time runs out first, the kernel sends `SIGALRM`, the handler runs, and `read` fails with `EINTR` instead of going back to sleep:

```flow
[alarm(5)] --> [read() sleeps] --SIGALRM--> [handler runs] --> {read fails: EINTR}
```

It works, but it has two problems. A process has only one alarm, so a library function that borrows it breaks any other code using it. And there is a race: if the signal arrives just before `read` starts, the handler runs too early, and `read` then sleeps with no alarm left to wake it. There is a better tool.

## Waiting with `poll`

`poll` asks the kernel a different question: not "give me data", but "tell me when this descriptor has something for me, and do not wait longer than this".

```call
ready = poll(&p, 1, timeout_ms)
ready: descriptors that are ready; `0` on timeout, `-1` on error
&p: an array of `struct pollfd`, here just one
1: how many entries the array has
timeout_ms: the most to wait, in ms; `0` checks, negative waits forever
```

Each `struct pollfd` names one descriptor and what you want to know about it:

```c
struct pollfd p = { .fd = fd, .events = POLLIN };
```

`events = POLLIN` means "wake me when `fd` is readable". The kernel answers in `p.revents`, which it fills in on return. Then you call `read`, which now returns at once.

```flow
[your program] --poll(fd, 1000 ms)--> {kernel waits}
{kernel waits} --ready, or 0 on timeout--> [your program]
[your program] --read() returns at once--> [buf]
```

A `timeout_ms` of `0` does not sleep at all: it just reports what is true right now. A negative timeout means no limit, and `poll` then waits like a plain `read` would.

## What "readable" means

"Readable" means a `read` would not block. That covers more than data:

- **Data is waiting.** `revents` has `POLLIN`. `read` returns what is there, perhaps fewer bytes than you asked for.
- **End of file.** The writer closed its end of the pipe: `revents` has `POLLHUP`, and maybe `POLLIN` too if the writer left data behind. `read` returns that data first, then `0`.
- **A descriptor that is not open.** `poll` does not fail with `EBADF` for it. It returns `1` and sets `POLLNVAL`. `read` then fails with `EBADF`. (A negative `fd` is different: `poll` skips that entry and just waits.)

So you do not have to decode `revents` here. Whenever `poll` says the descriptor is ready, calling `read` gives the right answer: data, `0`, or `-1` with the right `errno`.

## Measuring time

To know how much time is left, you need a clock. Use one that only moves forward:

```call
r = clock_gettime(CLOCK_MONOTONIC, &ts)
r: `0` on success, `-1` with `errno` set
CLOCK_MONOTONIC: time since an arbitrary start; never jumps
&ts: filled with `tv_sec` and `tv_nsec`
```

The time of day (`CLOCK_REALTIME`, `gettimeofday`) can jump forward or back when the clock is adjusted, and a timeout measured with it would end far too early or far too late. The monotonic clock's start point means nothing, so only differences between two readings matter. In milliseconds, a reading is `tv_sec * 1000 + tv_nsec / 1000000`; use `long long` so it cannot overflow.

## Demo: noticing when input goes quiet

This filter copies standard input to standard output. Each time a whole second passes with no input, it says so on standard error. At the end it prints how long it ran.

```c idle.c
/* idle.c: copy stdin to stdout, reporting quiet seconds. */
#include <poll.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>

static double now(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ts.tv_sec + ts.tv_nsec / 1e9;
}

int main(void) {
    double start = now();
    int quiet = 0;
    char buf[4096];

    for (;;) {
        struct pollfd p = { .fd = 0, .events = POLLIN };
        int ready = poll(&p, 1, 1000);
        if (ready == -1) {
            perror("idle: poll");
            return 1;
        }
        if (ready == 0) {
            fprintf(stderr, "(quiet for %d s)\n", ++quiet);
            continue;
        }
        ssize_t n = read(0, buf, sizeof buf);
        if (n == -1) {
            perror("idle: read");
            return 1;
        }
        if (n == 0)
            break;
        quiet = 0;
        if (write(1, buf, n) != n)
            return 1;
    }
    fprintf(stderr, "end of input after %.1f s\n",
            now() - start);
    return 0;
}
```

1. `now` reads the monotonic clock and turns it into seconds. `main` takes one reading at the start and one at the end, and prints the difference.
2. The `pollfd` is set up fresh on every pass. The designated initializer also sets `revents` to `0`.
3. `poll` waits at most 1000 ms for descriptor `0`. A result of `0` means a quiet second: the program reports it and polls again.
4. Any positive result means `read` will not block. It returns data, `0` at end of file (which ends the loop), or `-1`.
5. This program installs no signal handlers, so `poll` cannot fail with `EINTR` here. Your function will not be so lucky.

Compile it and feed it input with a pause in the middle. Then try a directory and a closed standard input:

```console
$ gcc -Wall -Wextra -o idle idle.c
$ (echo one; sleep 2.5; echo two) | ./idle
one
(quiet for 1 s)
(quiet for 2 s)
two
end of input after 2.5 s
$ ./idle < /etc
idle: read: Is a directory
$ ./idle <&-
idle: read: Bad file descriptor
```

In the last two runs, `poll` reported the descriptor as ready (`POLLIN` for the directory, `POLLNVAL` for the closed descriptor). The error only came from `read`.

## When a signal cuts the wait short

If a signal handler runs while `poll` sleeps, `poll` returns `-1` with `errno` set to `EINTR`. Unlike `read`, `poll` is never restarted after a handler, not even when the handler was installed with `SA_RESTART`. So a caller that just wants to wait has to call `poll` again.

But not with the same timeout. Suppose the timeout is 200 ms and a signal arrives every 25 ms. Starting the full 200 ms over after each one means the timeout never ends. Instead, fix the **deadline** once, before the first `poll`, and after each `EINTR` wait only for what is left:

```flow
[deadline = now + timeout] --> [poll(left)] --EINTR--> [left = deadline - now]
[left = deadline - now] --poll again--> [poll(left)]
```

If `left` has dropped to `0` or below, poll with `0`: one last check, no more waiting. A negative timeout has no deadline, so after `EINTR` it simply waits again without a limit.

## Your turn

```c
ssize_t read_with_timeout(int fd, void *buf, size_t count, int timeout_ms);
```

- Wait with `poll` until `fd` is readable, for at most `timeout_ms` milliseconds. Then call `read(fd, buf, count)` once and return what it returns: the number of bytes read, or `0` at end of file. Like `read`, return as soon as some data is there, even if it is less than `count` bytes.
- If the time runs out first, return `-1` and set `errno` to `ETIMEDOUT`.
- A `timeout_ms` of `0` checks without waiting. A negative `timeout_ms` waits without a limit (`poll` treats a negative timeout the same way), even after a signal.
- If `poll` fails with `EINTR`, a signal handler ran while you were waiting. Wait again, but only for the time that is **left**: measure it with `clock_gettime(CLOCK_MONOTONIC, ...)`. A signal must neither end the wait early nor make it longer.
- On other errors return `-1` with `errno` set by `poll` or `read`. A descriptor that is not open must give `EBADF`.
- Leave `fd` as you found it: do not make it nonblocking.

The tests use pipes. They check data that is already there, data that arrives later, data a writer left before it closed the pipe, end of file, a timeout of `0` and of `-1`, a descriptor that is not open, and a child that sends `SIGUSR1` while you wait. They also time the calls, with generous margins: a `100` ms timeout must not end before about `90` ms, data that is already there must not wait for the timeout, and a stream of signals must not stretch a `200` ms timeout.

## Things to know

- Read only once, with the `count` you were given. A test reads 5 bytes of an 11-byte message and then expects the other 6 from the next call.
- `O_NONBLOCK` is not needed: `poll` already tells you `read` will not block. The tests check the descriptor's flags with `fcntl` afterwards.
- The tests' `SIGUSR1` handler is installed without `SA_RESTART`. If `read` itself is ever interrupted, calling it again is safe.
- Do the deadline arithmetic in `long long` milliseconds. The time left is never more than the original `timeout_ms`, so it fits back into the `int` that `poll` takes.

## Summary

- A blocking `read` has no timeout. The `alarm` plus `SIGALRM` trick adds one, but it is racy and uses the process's only alarm.
- `poll` waits until a descriptor is ready or a timeout ends: it returns the number ready, `0` on timeout, or `-1` with `errno`.
- "Readable" includes end of file and a bad descriptor. After `poll` says ready, `read` gives the right answer.
- Measure timeouts with `CLOCK_MONOTONIC`, never the time of day.
- `poll` fails with `EINTR` after any signal handler, `SA_RESTART` or not. Retry with the time left until a fixed deadline.

Next, [Terminate a Child](#/ex/terminate-child) sends signals to another process: `SIGTERM` first, then `SIGKILL` if a grace period runs out.

## Useful man pages

`man 2 poll`, `man 2 read`, `man 2 clock_gettime`, `man 2 alarm`, `man 7 signal` (section "Interruption of system calls")
