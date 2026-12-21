# Read a Whole File

Write `read_file`, which loads a whole file into memory. Along the way you meet the most important fact about `read`: each call gives you *some* of the data, and only a return value of `0` tells you that you have it all.

## In this lesson

- Opening a file for reading with `O_RDONLY`
- What `read` returns: a count, `0` at the end, `-1` on error
- Why a file's size cannot tell you how much to read
- Growing a buffer with `realloc` while the data keeps coming
- Leaving nothing behind when a call fails

## Opening a file for reading

In the last lesson you opened a file to write it. Reading needs less: no `O_CREAT`, no `O_TRUNC` and no mode, because nothing gets created.

```call
fd = open(path, O_RDONLY)
fd: a new file descriptor, or `-1` with `errno` set
path: the file to read, relative or absolute
O_RDONLY: open for reading only
```

If the file does not exist, `open` fails with `ENOENT`, and there is nothing to clean up yet. Once `open` succeeds, you own a descriptor, and every way out of your function has to `close` it.

## read hands over some of the data

```call
n = read(fd, buf + len, room)
n: bytes actually read; `0` at end of file, `-1` on error
fd: the descriptor from `open`
buf: the start of your buffer
len: how many bytes you already have, so new data goes after them
room: the most to read; never more than is free in `buf`
```

`read` copies bytes from the kernel into your buffer and returns how many it copied. While there is data, that can be anything from `1` up to `room`. It never adds a `'\0'` and it does not care whether the bytes are text.

```flow
[file] --read()--> [buf + len] --len += n--> [bytes so far]
```

So the loop is always the same: read, add `n` to `len`, read again. Each call picks up where the last one stopped, because the kernel remembers your position in the file.

A short count does **not** mean the end. A regular file usually fills your buffer until its last chunk. A pipe or a terminal hands over only what has arrived so far, and the next `read` waits for more. Only `0` means end of file. `-1` means an error, and `errno` says which one.

## The size is not the answer

It is tempting to ask how big the file is, allocate that much, and read it in one call. That breaks in two common cases:

- Files in `/proc` report a size of `0`. The kernel writes their text at the moment you read them, so there is no size to report in advance.
- A pipe has no size at all. The data does not exist yet; another process is still writing it.

A loop that reads until `read` returns `0` works for all of them, and for ordinary files too. The demo shows both cases.

## Growing the buffer

You do not know in advance how much is coming, so start with a buffer of some size, say 4096 bytes, and make it bigger whenever it fills up.

```call
bigger = realloc(buf, cap * 2)
bigger: the new buffer, or `NULL` if there is no memory
buf: the buffer you have now, from `malloc`
cap: its current size in bytes
```

`realloc` keeps your bytes but may move them to a new address. If it fails it returns `NULL` and leaves the old buffer alone. Writing `buf = realloc(buf, ...)` would then lose your only pointer to it, so the old buffer could never be freed. Keep the result in a separate variable and only replace `buf` when it is not `NULL`.

Doubling the size each time keeps the number of copies small: a buffer that starts at 4096 bytes reaches 1 MiB after only eight doublings.

Neither `malloc` nor `realloc` clears memory. The byte after your data holds whatever was there before, so if you want a `'\0'` there, you have to store it yourself, and you need a free byte to store it in.

## Demo: watching read hand over chunks

This program reads a file, or its standard input if you name no file, and prints how many bytes each `read` returned. It throws the bytes away, so one fixed buffer is enough.

```c chunks.c
/* chunks.c: show what each read() call hands back. */
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    int fd = 0; /* no argument: read standard input */
    if (argc > 1) {
        fd = open(argv[1], O_RDONLY);
        if (fd == -1) {
            perror(argv[1]);
            return 1;
        }
    }

    char buf[4096];
    long total = 0;
    int calls = 0;
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf)) > 0) {
        calls++;
        total += n;
        printf("read %d: %zd bytes\n", calls, n);
    }
    if (n == -1) {
        perror("read");
        close(fd);
        return 1;
    }
    printf("read %d: 0, end of file\n", calls + 1);
    printf("total: %ld bytes\n", total);
    close(fd);
    return 0;
}
```

1. With no argument, `fd` stays `0`, standard input, which the shell has already opened. Otherwise `open` with `O_RDONLY` gives a new descriptor, and a failure is reported with `perror` before anything else happens.
2. The loop calls `read`, keeps the result in `n` and goes on while it is positive. Each pass reuses the start of `buf`, because the program only counts the bytes. Your function will instead read into `buf + len` and keep them.
3. When the loop ends, `n` is either `0` (end of file) or `-1` (an error). The `if` tells them apart.
4. The error path closes the descriptor before it returns. So does the normal path.

Compile it and feed it a regular file, a `/proc` file and a pipe whose data arrives in two parts, one second apart:

```console
$ gcc -Wall -Wextra -o chunks chunks.c
$ seq 3000 > numbers.txt
$ ./chunks numbers.txt
read 1: 4096 bytes
read 2: 4096 bytes
read 3: 4096 bytes
read 4: 1605 bytes
read 5: 0, end of file
total: 13893 bytes
$ wc -c numbers.txt
13893 numbers.txt
$ stat -c %s /proc/self/status
0
$ ./chunks /proc/self/status
read 1: 1556 bytes
read 2: 0, end of file
total: 1556 bytes
$ (echo first; sleep 1; echo second) | ./chunks
read 1: 6 bytes
read 2: 7 bytes
read 3: 0, end of file
total: 13 bytes
$ ./chunks missing.txt
missing.txt: No such file or directory
$ ./chunks /etc
read: Is a directory
```

The regular file came in full buffers and a short last chunk, and the total matches `wc -c`. The `/proc` file claims a size of `0` but holds over a thousand bytes (the exact number depends on the system). The pipe gave a short read of 6 bytes in the middle of its data: `read` returned what had arrived and did not wait for the rest.

## When something fails

The last run shows a trap: `open` accepted the directory `/etc`, and the error only came from `read`, as `EISDIR`. By then the program held a descriptor, and in your function it will also hold a buffer from `malloc`. Every exit has to give both back.

`free` and `close` run after the failing call, and `close` may change `errno`. Save it first and put it back, so the caller sees the reason of the call that really failed:

```c
int saved = errno;
free(buf);
close(fd);
errno = saved;
return NULL;
```

## Your turn

```c
char *read_file(const char *path, size_t *length);
```

- Open `path` for reading and `read` until the end of the file.
- Return the contents in a buffer from `malloc` (or `realloc`), followed by an extra `'\0'` byte so text files can be used as C strings. The caller frees it.
- Store the number of bytes read in `*length`. It does not count the extra `'\0'`, and it is the only way to know the size when the file contains `'\0'` bytes itself.
- An empty file gives an empty string (not `NULL`) and a length of `0`.
- On failure return `NULL`, with `errno` still set by the call that failed. Free your buffer and close the descriptor on every path.

The tests read a small text file, an empty file, a 1 MiB file, binary data with zero bytes, `/proc/self/status` and a pipe whose data arrives in pieces. They check the length and the final `'\0'`, that no descriptor is left open, and that a missing file gives `ENOENT` and a directory gives `EISDIR`.

## Things to know

- Keep one byte free for the final `'\0'` and store it yourself. The tests fill the heap with junk first, so a missing `'\0'` shows up.
- The 1 MiB file is exactly a power of two, so a buffer that doubles from 4096 can end up exactly full. Make sure there is room for the `'\0'` before you store it.
- The tests reach the pipe through its name `/proc/self/fd/N`, so your function gets it with a plain `open`, like any other path.
- For a directory, `open` with `O_RDONLY` succeeds and the first `read` fails with `EISDIR`. Your error path must still free the buffer and close the descriptor.

## Summary

- Open a file for reading with `open(path, O_RDONLY)`; no mode is needed.
- `read` returns how many bytes it copied, which may be fewer than you asked for. Only `0` means end of file, and `-1` means an error.
- A file's reported size is not reliable: `/proc` files say `0`, and pipes have no size. Read until `0` instead.
- Grow the buffer with `realloc`, doubling it, and keep the result in a separate variable until you know it is not `NULL`.
- Memory from `malloc` is not cleared: store the final `'\0'` yourself.
- On an error path, free and close what you hold, and save and restore `errno` around it.

Next, [Copy a File](#/ex/copy-file) reads in chunks the same way and writes each chunk to a second file.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 close`, `man 3 malloc`, `man 3 realloc`
