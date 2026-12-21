# Write It All

`read` and `write` may move fewer bytes than you asked for, and a signal can interrupt them halfway. Write the two helpers every serious Linux program carries around: one that writes a whole buffer no matter what, and one that reads exactly as many bytes as you need.

## In this lesson

- Why `read` and `write` return a count, and when that count is smaller than you asked
- The write-the-rest loop, and what the next `write` tells you after a short one
- Signals and `EINTR`: a call that was interrupted before it moved anything
- Reading an exact amount: stop at `count`, stop at end of file
- A demo that shows each of these results on a real run

## A count, not a promise

When you call `write(fd, buf, 3000)`, you are asking for 3000 bytes. The kernel answers with how many it actually took. Usually that is all of them, but only the return value tells you:

```flow
[3000 bytes in `buf`] --write()--> {kernel} --took 512--> [file at its size limit]
```

A **short write** is not an error. It happens when:

- a signal arrives after some data has already gone out, typically while `write` waits for room in a full pipe or socket;
- the descriptor is non-blocking and the pipe or socket buffer fills up;
- the file hits a limit, such as a full disk or a file size limit (`ulimit -f`).

`read` behaves the same way. On a regular file you get the full amount until you near the end. A pipe, a terminal or a socket hands over whatever has arrived so far, which may be a single line out of a long message. A short read in the middle of the data is normal. Only `0` means end of file.

## Writing the rest

You wrote this loop inside [Copy a File](#/ex/copy-file). Here it becomes a function of its own. The fix for a short write is to write again, starting where the kernel stopped. You keep two things: a pointer to the first byte not written yet, and how many bytes are left.

```call
w = write(fd, p, left)
w: bytes written this time; `-1` on error
fd: where the bytes go
p: the first byte not written yet
left: how many bytes are still to go
```

After each call, move `p` forward by `w` and take `w` off `left`. When `left` reaches `0`, you are done. If it starts at `0`, there is nothing to do at all.

Why would the next call do any better? Often it simply does: the reader drained the pipe, the signal is over. And when it cannot, it now fails with `-1`, and `errno` says why. A file size limit shows both steps:

```flow
[3000 left] --write() takes 512--> [2488 left] --write() fails--> {`EFBIG`}
```

The first call fills the file up to the limit and reports a short count. Only the second call, which cannot write a single byte, fails with `EFBIG` (if the program ignores the signal `SIGXFSZ`; see Things to know). That error is the real reason, and it is the one your caller wants to see. A full disk works the same way with `ENOSPC`.

## Interrupted calls: `EINTR`

A **signal** is a notification the kernel delivers to a process: a timer went off (`SIGALRM`), the user pressed Ctrl-C. If the program installed a handler, the kernel pauses the process and runs it. Sometimes the process was waiting inside a `read` or `write`:

```flow
[`read` waits for data] --`SIGALRM`--> [handler runs] --returns--> [`read` returns `-1`, `EINTR`]
```

If the call had not moved any data yet, it fails with `EINTR`. Nothing was transferred, nothing is wrong: just call it again. If some data had already moved, you get a short count instead, which your loop already handles.

Whether you ever see `EINTR` depends on how the handler was installed. With the `SA_RESTART` flag, the kernel quietly restarts an interrupted `read` or `write` for you. Without it, the call returns `EINTR`. A helper like yours cannot know how its caller set up signals, so it must treat `EINTR` as "try again" and every other error as a real failure.

## Reading an exact amount

Many formats have fixed-size parts: a 4-byte length in front of a message, a 512-byte header, a record of a known size. To fill such a part you call `read` in a loop, asking each time only for what is still missing:

```call
n = read(fd, p + got, count - got)
n: bytes read this time; `0` at end of file, `-1` on error
p + got: where the next byte goes
count - got: what is still missing, never more
```

Here `p` is the start of your buffer and `got` counts the bytes you have so far. Asking for "what is still missing" is important. If you asked for a whole buffer, `read` could hand you bytes beyond `count`, and you cannot put them back into a pipe. They belong to whoever reads next.

End of file can come before you have `count` bytes. Then there is nothing to wait for: stop and report what you got, which may be `0`.

## Demo: a meter for `read` and `write`

This program copies standard input to standard output, one `read` and one `write` per chunk, and reports on standard error what each call returned. It also sets a one-second alarm with a handler that has no `SA_RESTART`, so you can watch `EINTR` happen.

```c meter.c
/* meter.c: copy stdin to stdout, and report on stderr
   what every read() and write() returned. */
#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static void on_alarm(int sig) {
    (void)sig;
}

int main(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_alarm; /* no SA_RESTART */
    sigaction(SIGALRM, &sa, NULL);
    alarm(1); /* one SIGALRM, a second from now */

    char buf[65536];
    ssize_t n;
    while ((n = read(0, buf, sizeof buf)) != 0) {
        if (n == -1) {
            if (errno != EINTR) {
                perror("meter: read");
                return 1;
            }
            fprintf(stderr, "read: EINTR, nothing read\n");
            continue;
        }
        ssize_t w = write(1, buf, n);
        if (w == -1) {
            perror("meter: write");
            return 1;
        }
        fprintf(stderr, "read %zd, wrote %zd\n", n, w);
    }
    fprintf(stderr, "end of input\n");
    return 0;
}
```

1. `memset` clears `sa`, so `sa_flags` is `0`. That is what leaves out `SA_RESTART`. The empty handler only has to exist: without it, `SIGALRM` would kill the program.
2. `alarm(1)` asks the kernel to send `SIGALRM` once, one second from now.
3. The loop reads until `read` returns `0`. An `EINTR` is reported and the loop simply reads again. Any other error ends the program.
4. Each chunk gets a single `write`, and both counts are printed. On purpose, the meter does **not** write the rest after a short write.

Compile it and feed it input in different ways. `sleep` makes the data arrive late, `ulimit -f 1` limits files to one block in a subshell (the `sh` of the Linux in this page counts 512-byte blocks, as in the run below; bash counts 1024-byte blocks, so in bash that run shows `1024` instead), and `/dev/full` fails every write as if the disk were full:

```console
$ gcc -Wall -Wextra -o meter meter.c
$ (printf 'one\n'; sleep 0.3; printf 'three\n') | ./meter > out.txt
read 4, wrote 4
read 6, wrote 6
end of input
$ cat out.txt
one
three
$ (sleep 2; echo late) | ./meter > out.txt
read: EINTR, nothing read
read 5, wrote 5
end of input
$ head -c 3000 /dev/zero > zeros.bin
$ (ulimit -f 1; ./meter < zeros.bin > copy.bin)
read 3000, wrote 512
end of input
$ wc -c < copy.bin
512
$ echo hi | ./meter > /dev/full
meter: write: No space left on device
```

Look at what each run shows:

- The pipe gave two short reads, `4` and `6`, because that is how the data arrived, though the buffer had room for 65536.
- The alarm went off while `read` waited for the late writer. It failed with `EINTR`, the next `read` got the data, and nothing was lost.
- The size limit cut the `write` short at one block: 512 bytes in this page's terminal (1024 in bash). The meter did not try again, so the other 2488 bytes (1976 in bash) silently went missing. Had it called `write` for the rest, the kernel would have sent it `SIGXFSZ`, which kills a program by default. A program that ignores that signal gets `EFBIG` from the call instead, and learns why.
- The last run is a plain failure: every write to `/dev/full` fails with `ENOSPC`, and `perror` prints the message for it.

## Your turn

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

The tests write to a file, write `0` bytes, push 256 KiB through a pipe to a slow reader while signals interrupt, hit a 1000-byte file size limit (`EFBIG`), write to a pipe nobody reads (`EPIPE`), read a file 8 bytes at a time, collect pipe data that arrives in pieces, retry after `EINTR`, stop short at end of file and then return `0`, and pass a closed descriptor to both functions (`EBADF`).

## Things to know

- You cannot do arithmetic on a `void *` in standard C. Copy `buf` into a `const char *` (or `char *` for reading) and move that pointer.
- At a file size limit, the first `write` is short and the next one fails with `EFBIG`. With that failure the kernel also sends the signal `SIGXFSZ`, which would kill the process by default. The tests ignore `SIGXFSZ`.
- Writing to a pipe whose read end is closed raises the signal `SIGPIPE`, which kills the process by default. If the program ignores `SIGPIPE`, `write` fails with `EPIPE` instead. The tests ignore it.
- The tests use a pipe with another process on the other end, and an interval timer that sends `SIGALRM` every 10 ms through a handler without `SA_RESTART`, to make short transfers and `EINTR` actually happen.

## Summary

- `read` and `write` return how many bytes they moved, and that can be fewer than you asked. A short count is not an error.
- To write a whole buffer, loop: advance the pointer, shrink the count, write again. After a short write, the next call reports the real error, such as `EFBIG` or `ENOSPC`.
- `EINTR` means a signal handler ran before any data moved. Retry the call. Treat every other error as a failure and leave `errno` alone.
- To read an exact amount, ask each time only for what is still missing, and stop early when `read` returns `0` at end of file.

Next, [Redirect Standard Output](#/ex/redirect-stdout) points descriptor 1 at a file with `dup2`, the way a shell does for `>`.

## Useful man pages

`man 2 write`, `man 2 read`, `man 7 signal` (section "Interruption of system calls"), `man 7 pipe`, `man 2 sigaction`, `man 2 alarm`
