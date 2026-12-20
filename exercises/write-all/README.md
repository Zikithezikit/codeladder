# Write It All

`read` and `write` may transfer fewer bytes than you asked for, and a signal can interrupt them halfway. Write the two helpers every serious Linux program carries around: one that writes a whole buffer no matter what, and one that reads exactly as many bytes as you need.

## Instructions

```c
int write_all(int fd, const void *buf, size_t count);
ssize_t read_exactly(int fd, void *buf, size_t count);
```

`write_all` writes all `count` bytes of `buf` to `fd`:

- If `write` returns fewer bytes than asked, call it again for the rest.
- If `write` fails with `EINTR`, call it again.
- Return `0` once everything is written. On any other error return `-1`, with `errno` set by the failing `write`. Writing `0` bytes succeeds at once.

`read_exactly` reads `count` bytes from `fd` into `buf`:

- Keep calling `read` until you have `count` bytes, retrying after `EINTR`. Never read more than `count` bytes: the rest of the data belongs to the next caller.
- Return the number of bytes read. That is `count`, unless end of file comes first: then return what you got (`0` if there was nothing left).
- On an error other than `EINTR` return `-1`, with `errno` set by the failing `read`.

## Things to know

- A **short write** (fewer bytes than asked) happens when a signal arrives after some data has gone out, when a pipe or socket buffer fills up, or when the file hits a limit. It is not an error: the return value says how much went out, and you continue from there.
- If the very next `write` then fails, that error is the real reason. For example, a file size limit (`ulimit -f`) first gives a short write, then `EFBIG` (plus the signal `SIGXFSZ`, which the tests ignore).
- `EINTR` means a signal handler ran while the call was blocked **before** any data moved. Nothing was transferred: just try again. For `read` and `write` it only happens when the handler was installed without the `SA_RESTART` flag, but a helper like yours cannot know how its caller set up signals.
- For `read`, a short count before end of file is equally normal: a pipe hands over whatever its writer has written so far. Only `0` means end of file.
- Writing to a pipe whose read end is closed raises the signal `SIGPIPE`, which kills the process by default. If the program ignores `SIGPIPE`, `write` fails with `EPIPE` instead. The tests ignore it.
- The tests use a pipe with another process on the other end, and an interval timer that sends `SIGALRM` every 10 ms, to make short transfers and `EINTR` actually happen.

## Useful man pages

`man 2 write`, `man 2 read`, `man 7 signal` (section "Interruption of system calls"), `man 7 pipe`
