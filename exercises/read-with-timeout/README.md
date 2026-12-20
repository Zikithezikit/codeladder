# Read with a Timeout

Write `read_with_timeout`: a `read` that gives up when no data arrives in time. Every program that talks to another process or the network needs this, and doing it right means dealing with signals that interrupt the wait.

## Instructions

```c
ssize_t read_with_timeout(int fd, void *buf, size_t count, int timeout_ms);
```

- Wait with `poll` until `fd` is readable, for at most `timeout_ms` milliseconds. Then call `read(fd, buf, count)` once and return what it returns: the number of bytes read, or `0` at end of file. Like `read`, return as soon as some data is there, even if it is less than `count` bytes.
- If the time runs out first, return `-1` and set `errno` to `ETIMEDOUT`.
- A `timeout_ms` of `0` checks without waiting. A negative `timeout_ms` waits without a limit (`poll` treats a negative timeout the same way), even after a signal.
- If `poll` fails with `EINTR`, a signal handler ran while you were waiting. Wait again, but only for the time that is **left**: measure it with `clock_gettime(CLOCK_MONOTONIC, ...)`. A signal must neither end the wait early nor make it longer.
- On other errors return `-1` with `errno` set by `poll` or `read`. A descriptor that is not open must give `EBADF`.
- Leave `fd` as you found it: do not make it nonblocking.

The tests use pipes. They check data that is already there, data that arrives later, data a writer left before it closed the pipe, end of file, a timeout of `0` and of `-1`, and a child that sends `SIGUSR1` while you wait. They also time the calls, with generous margins: a `100` ms timeout must not end before about `90` ms, and data that is already there must not wait for the timeout.

## Things to know

- `poll(fds, nfds, timeout)` sleeps until one of the descriptors is ready or the timeout ends. It returns how many descriptors are ready, `0` on timeout, or `-1` with `errno`. Set `events = POLLIN` to wait for "readable"; the kernel fills in `revents`.
- "Readable" means `read` will not block. That includes end of file (the writer closed the pipe: `POLLHUP`, maybe with data still waiting in it) and a bad descriptor (`POLLNVAL`). In every one of these cases, calling `read` gives the right answer: data, `0`, or `-1` with `EBADF`.
- `poll` is never restarted after a signal handler runs, not even with `SA_RESTART`: it always fails with `EINTR`. Retrying with the full timeout each time can make a call wait forever if signals keep coming.
- Use `CLOCK_MONOTONIC` for timeouts. The time of day (`CLOCK_REALTIME`, `gettimeofday`) can jump when the clock is adjusted.
- The old way to time out a `read` was `alarm` plus a `SIGALRM` handler installed without `SA_RESTART`, so that `read` fails with `EINTR`. It works, but there is only one alarm per process and a race if the signal comes just before `read` starts. `poll` has neither problem.

## Useful man pages

`man 2 poll`, `man 2 read`, `man 2 clock_gettime`, `man 7 signal` (section "Interruption of system calls")
