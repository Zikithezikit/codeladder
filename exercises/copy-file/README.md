# Copy a File

Write `copy_file`, a small version of `cp`, using only the low-level system calls `open`, `read`, `write` and `close`.

## In this lesson

- Descriptors 0, 1 and 2, and how the shell connects them
- Opening the source and the destination, and in which order
- The copy loop: `read` a chunk, `write` it out, stop when `read` returns `0`
- Why `write` can write less than you asked for
- Cleaning up after an error without losing `errno`

## Descriptors from the shell

As you saw in [Write a Message](#/ex/write-message), every program starts with three descriptors already open. Usually they are connected to the terminal:

```flow
[keyboard] --fd 0: standard input--> [your program] --fd 1: standard output--> [screen]
[your program] --fd 2: standard error--> [screen]
```

The shell can redirect them (`< file`, `> file`, `|`) before the program starts, and the program cannot tell the difference: it still reads fd 0 and writes fd 1. So a program that only reads fd 0 and writes fd 1 can copy one file to another without calling `open` at all: the shell does the opening, as the demo below shows.

## Opening both files

A copy needs two descriptors. The source is opened for reading, as in [Read a Whole File](#/ex/read-file): `open(src, O_RDONLY)`. The destination is opened the way Write a Message opened its file:

```call
out = open(dst, flags, 0644)
out: a new file descriptor, or `-1` with `errno` set
dst: the path of the file to write
flags: `O_WRONLY | O_CREAT | O_TRUNC`
0644: permissions for a new file, minus the umask
```

Exactly one of `O_RDONLY`, `O_WRONLY` and `O_RDWR` says how you will use the file; the other flags add behavior. `O_TRUNC` matters here: copy a short file over a long one without it, and the old file's tail stays after your data.

Open the source first. If it is missing, you stop before you have created or emptied the destination for nothing.

## The copy loop

```flow
[source file] --read()--> [buf] --write()--> [destination file]
```

Read a Whole File kept everything in memory. A copy does not need to, and should not: the file may be bigger than memory, and each chunk can go out as soon as it comes in. So you move the data through one fixed buffer, a chunk at a time.

```call
n = read(in, buf, sizeof buf)
n: bytes actually read; `0` at end of file, `-1` on error
in: the descriptor to read from
buf: where the bytes go
sizeof buf: the most to read; never more than `buf` holds
```

With a 4096-byte buffer, a 10,000-byte file comes back as 4096, 4096, 1808, and then `0`. As before, only `0` means the end; a pipe can return fewer bytes in the middle of the data. Either way, write out exactly the `n` bytes you got and read again.

## Partial writes

```call
w = write(out, p, n)
w: bytes actually written, possibly fewer than `n`; `-1` on error
out: the descriptor to write to
p: the first byte not yet written
n: how many bytes are left: what `read` returned, not `sizeof buf`
```

Write a Message warned that `write` may write fewer bytes than you asked for. It happens, for example, when the disk fills up partway through, or when a signal arrives while `write` is waiting for room in a pipe. It still returns how many bytes it wrote, so the fix is a loop: move `p` forward by `w`, take `w` off `n`, and write again until `n` is `0`.

## Demo: an uppercase filter

Here is a filter like `tr a-z A-Z`. It reads standard input and writes the same bytes, in upper case, to standard output. It needs no `open` at all, because its descriptors come from the shell.

```c upper.c
/* upper.c: copy stdin to stdout in upper case. */
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(void) {
    char buf[4096];
    ssize_t n;

    while ((n = read(0, buf, sizeof buf)) > 0) {
        for (ssize_t i = 0; i < n; i++)
            buf[i] = toupper((unsigned char)buf[i]);

        char *p = buf;
        while (n > 0) {
            ssize_t w = write(1, p, n);
            if (w == -1) {
                perror("upper: write");
                return 1;
            }
            p += w;
            n -= w;
        }
    }
    if (n == -1) {
        perror("upper: read");
        return 1;
    }
    return 0;
}
```

1. The outer loop is the read, assign and test idiom: call `read`, keep its result in `n`, and go on while it is positive. It stops on `0` (end of input) or `-1` (an error).
2. Only the first `n` bytes of `buf` are new. The rest is left over from an earlier chunk, so the conversion stops at `n`.
3. The inner loop is the partial-write loop from the previous section. When it ends, `n` is `0` and the outer loop reads the next chunk.
4. After the loop, `n == -1` tells an error apart from the end of the input. `perror` prints the message for the current `errno`.

Compile it and try it. The last two runs fail on purpose: `/dev/full`, where every write fails as if the disk were full, and a directory given as input:

```console
$ gcc -Wall -Wextra -o upper upper.c
$ echo 'hello, kernel' | ./upper
HELLO, KERNEL
$ printf 'one\ntwo\n' > notes.txt
$ ./upper < notes.txt > shout.txt
$ cat shout.txt
ONE
TWO
$ echo x | ./upper > /dev/full
upper: write: No space left on device
$ ./upper < /etc
upper: read: Is a directory
```

As in Read a Whole File, the shell could open the directory `/etc`; the error came from the first `read`.

## Cleaning up after an error

A copy opens two files, so it can fail halfway: the source opened but the destination did not, or a `write` failed in the middle. Every path out of the function has to close exactly what is open at that point. As in Read a Whole File, save `errno` before the cleanup, because `close` may change it, and put it back afterwards. Here the destination failed to open, so only the source is closed:

```c
int saved = errno;
close(in);
errno = saved;
return -1;
```

## Your turn

```c
int copy_file(const char *src, const char *dst);
```

- Open `src` for reading first. If that fails, return without creating `dst`.
- Open `dst` for writing. Create it if it does not exist, with permissions `0644` (the kernel applies your umask), and truncate it if it does.
- Copy the data in chunks: `read` into a buffer, then `write` what you read. Files can be bigger than any buffer, so loop until `read` returns `0`, which means end of file.
- Return `0` on success. On failure (for example `ENOSPC` when the disk is full) return `-1`, with `errno` still set by the call that failed.
- Close every file descriptor you opened, on the error paths too. The tests check that none is left open.

The tests copy small, empty, large and binary files, and a pipe whose data arrives in pieces. They check that an existing destination is replaced, that it gets mode `0644`, and that `ENOENT`, `EISDIR` and `ENOSPC` come back correctly.

## Things to know

- The tests set the umask to `0`, so the new file gets exactly the mode you pass: use `0644`.
- The tests use `/dev/full` as `dst` to check your error path: every `write` to it fails with `ENOSPC`.
- When the source is a directory, `open` succeeds and the first `read` fails with `EISDIR`. Close both descriptors before you return.

## Summary

- Descriptors 0, 1 and 2 are open from the start, and the shell decides where they lead.
- Open the source with `O_RDONLY` first, then the destination with `O_WRONLY | O_CREAT | O_TRUNC` and a mode.
- `read` returns the number of bytes it read, and `0` only at the end. Loop until then, using the count you got back.
- `write` may write less than asked: loop until the whole chunk is out.
- On an error path, close what you opened, and save and restore `errno` around it.

Next, [Count Lines](#/ex/count-lines) reads a file in chunks and looks inside each one.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 write`, `man 2 close`, `man 3 errno`
