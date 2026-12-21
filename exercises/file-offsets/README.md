# Fixed-Size Records

Store and fetch fixed-size records by number, the way simple databases do. Record `i` lives at byte `i * RECORD_SIZE`, so you can jump straight to it instead of reading everything before it.

## In this lesson

- The file offset, and who shares it
- Moving the offset with `lseek`, and finding a file's size with it
- Records at fixed positions, and why `off_t` matters
- `pread` and `pwrite`: reading and writing at a position without moving the offset
- Holes: what happens when you write past the end of a file
- Descriptors that have no offset at all, and the `ESPIPE` error

## One offset per open file

[Append to a Log](#/ex/append-log) introduced the **file offset**: the byte where the next `read` or `write` starts. After `open` it is `0`, and each `read` or `write` moves it forward past the bytes it transferred. That is why every program in this unit could work from front to back without saying where:

```flow
[open: offset 0] --read 32 bytes--> [offset 32] --read 32 bytes--> [offset 64]
```

The offset belongs to the open file description, not to your code: every part of a program that uses the same descriptor moves the same marker. This lesson takes control of it.

## Moving it with lseek

Sequential access is not always what you want. To read byte 1000 you should not have to read the 1000 bytes before it. `lseek` sets the offset directly:

```call
pos = lseek(fd, offset, whence)
pos: the new offset, counted from the start; `-1` on error
fd: an open file descriptor
offset: how far to move; may be negative
whence: what to count from
```

`whence` is one of three constants:

- `SEEK_SET`: from the start of the file. `lseek(fd, 100, SEEK_SET)` puts the offset at byte 100.
- `SEEK_CUR`: from the current offset. `lseek(fd, 100, SEEK_CUR)` skips 100 bytes ahead.
- `SEEK_END`: from the end of the file. `lseek(fd, -100, SEEK_END)` lands 100 bytes before the end.

`lseek` transfers no data. It returns the new offset from the start, which makes two calls handy questions:

- `lseek(fd, 0, SEEK_CUR)` asks "where am I?" and moves nothing.
- `lseek(fd, 0, SEEK_END)` asks "how big is the file?", but it also moves you to the end. If someone still needs the old position, ask where you are first, and seek back to that offset with `SEEK_SET` afterwards.

An offset before the start of the file is an error: `lseek` fails with `EINVAL`.

## Records at fixed positions

If every record has the same size, a file can act as an array on disk. Record `i` starts at byte `i * RECORD_SIZE`, and the records sit side by side with no separators:

```flow
[record 0: bytes 0-31] --> [record 1: bytes 32-63] --> [record 2: bytes 64-95]
```

A record here is raw bytes, not a string. It can hold `'\0'` bytes anywhere, so copy and compare it with its length, never with `strlen` or `strcmp`.

Offsets have their own type, `off_t`. It is signed, and on 64-bit Linux it is 64 bits wide. Do the multiplication in `off_t`: with an `int` index, record 100 million at 32 bytes each would be 3.2 GB, more than an `int` can hold.

Updating one record with `lseek` alone takes care. Read it, change it, and write it back:

```flow
[lseek to 32] --> [read record 1] --> [lseek back to 32] --> [write record 1]
```

The second `lseek` is easy to forget. The `read` moved the offset to byte 64, so without it the `write` would land on record 2. And every one of these calls moves the shared offset, so any other code that was reading the file sequentially has lost its place.

## pread and pwrite

`pread` and `pwrite` solve both problems. They take the position as an argument and leave the file offset exactly where it was:

```call
n = pread(fd, buf, count, offset)
n: bytes read; `0` at or past the end; `-1` on error
fd: a descriptor that can seek
buf: where the bytes go
count: the most to read
offset: where in the file to start
```

```call
n = pwrite(fd, buf, count, offset)
n: bytes written, possibly fewer; `-1` on error
fd: a descriptor that can seek
buf: the bytes to write
count: how many to write
offset: where in the file to start
```

Each one does the positioning and the transfer in a single system call, without using or changing the file offset. Otherwise they behave like `read` and `write`: the return value is a count, and it can be short. `pread` returns fewer bytes than you asked for when the file ends in the middle of the range, and `0` when the range starts at or past the end. Reading past the end is not an error.

## Writing past the end: holes

Seeking past the end of a file is allowed. The file does not grow until you write there. When you do, the file's size jumps, and the gap between the old end and your data becomes a **hole**:

```flow
[data] --> {hole: reads back as zeros} --> [data]
```

Reading a hole gives zero bytes. Most filesystems do not even store it: they only remember that the range is empty. A file can report a size of a gigabyte and use a few kilobytes of disk.

## Demo: stamping text into a sparse file

This program writes a word at any byte offset in a file, then reports the file offset and the file's size. It uses `pwrite` for the write and `lseek` for both questions.

```c stamp.c
/* stamp.c: write text at a byte offset in a file. */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc != 4) {
        fprintf(stderr, "usage: stamp FILE OFFSET TEXT\n");
        return 2;
    }
    off_t where = strtoll(argv[2], NULL, 10);
    size_t len = strlen(argv[3]);

    int fd = open(argv[1], O_WRONLY | O_CREAT, 0644);
    if (fd == -1) {
        perror("stamp: open");
        return 1;
    }
    if (pwrite(fd, argv[3], len, where) == -1) {
        perror("stamp: pwrite");
        close(fd);
        return 1;
    }
    off_t here = lseek(fd, 0, SEEK_CUR);
    off_t size = lseek(fd, 0, SEEK_END);
    printf("offset %lld, size %lld\n",
           (long long)here, (long long)size);
    close(fd);
    return 0;
}
```

1. `strtoll` turns the offset argument into a number. A negative one is passed through on purpose, to see what the kernel says.
2. The `open` has no `O_TRUNC`. Stamping must change only the bytes it writes and keep everything else in the file.
3. `pwrite` writes `len` bytes starting at byte `where`. A short write is not checked here; a real program would loop as in Copy a File.
4. `lseek(fd, 0, SEEK_CUR)` reads the offset back. It is still `0` after the `pwrite`, because `pwrite` never touches it.
5. `lseek(fd, 0, SEEK_END)` returns the size. It moves the offset to the end, which does not matter here because the program closes the file next.

Compile it, stamp a word at the start and another about a megabyte in, and look at the result. Then try a pipe and a negative offset:

```console
$ gcc -Wall -Wextra -o stamp stamp.c
$ ./stamp notes.db 0 first
offset 0, size 5
$ ./stamp notes.db 1000000 last
offset 0, size 1000004
$ wc -c < notes.db
1000004
$ du -k notes.db
8	notes.db
$ od -A d -c notes.db
0000000   f   i   r   s   t  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0
0000016  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0  \0
*
1000000   l   a   s   t
1000004
$ ./stamp notes.db 2 X
offset 0, size 1000004
$ head -c 5 notes.db; echo
fiXst
$ ./stamp /dev/stdout 0 hi | cat
stamp: pwrite: Invalid seek
$ ./stamp notes.db -1 oops
stamp: pwrite: Invalid argument
```

The file is a million bytes long, but `du` shows that it takes only a few kilobytes of disk: the hole is not stored. `od` prints the zeros of the hole once and marks the repeats with `*`. Stamping `X` at byte 2 replaced one byte in the middle and left the size alone. With `| cat`, `/dev/stdout` is a pipe, and `pwrite` on it fails. (These runs are from the Linux in this page; with glibc, as on most desktop Linux systems, that line says `Illegal seek` instead.)

## When there is no offset

A pipe, a terminal or a socket is a stream: bytes arrive and are consumed, and there is no byte 100 to go back to. On those descriptors `lseek`, `pread` and `pwrite` all fail with `ESPIPE`, which `perror` reports as an illegal seek (glibc) or an invalid seek (musl, the C library of the Linux in this page). A negative position is a different mistake, and `pread` and `pwrite` reject it with `EINVAL`, as `lseek` does.

## Your turn

```c
#define RECORD_SIZE 32

int write_record(int fd, off_t index, const char *record);
int read_record(int fd, off_t index, char *record);
off_t count_records(int fd);
```

`fd` is a file the caller opened (and will close). A record is `RECORD_SIZE` raw bytes, not a string: it may contain `'\0'` bytes.

- `write_record` writes the `RECORD_SIZE` bytes at `record` as record number `index`, at byte `index * RECORD_SIZE`. Writing past the end of the file extends it. Returns `0`, or `-1` on failure.
- `read_record` reads record number `index` into the `RECORD_SIZE` bytes at `record`. Returns `1` if it read a whole record, `0` if the file ends before the end of that record, or `-1` on failure.
- `count_records` returns the number of whole records in the file. A partial record at the end does not count. Returns `-1` on failure.
- None of the three may change the descriptor's file offset: after the call, a plain `read` or `write` on `fd` continues where it would have before.
- On failure, leave `errno` as the system call set it. For example, a pipe cannot seek, so all three fail with `ESPIPE`; a negative `index` fails with `EINVAL`.

The tests write records out of order and overwrite one in the middle, count records with and without a partial one at the end, read past the end (up to record 100 million), write past the end and read the hole back as zeros, check the file offset before and after each call, and try a pipe and a negative index.

## Things to know

- `pwrite` and `pread` can transfer fewer bytes than asked, like `write` and `read`. Loop until the whole record is done, and treat a `0` from `pread` as the end of the file.
- After `write_record(fd, 9, ...)` on an empty file, the file holds ten records: records 0 to 8 are a hole, and each reads back as 32 zero bytes.
- Do not open a record file with `O_APPEND`: on Linux, `pwrite` on such a descriptor ignores the offset and appends.
- `count_records` must not trust that the offset is `0` when it is called. The tests move it first and check it afterwards.

## Summary

- The kernel keeps a file offset for each open file. `read` and `write` start there and move it forward.
- `lseek` sets the offset from the start, the current position or the end, and returns the new offset from the start. Seeking to the end gives you the file's size.
- `pread` and `pwrite` take the position as an argument and leave the offset alone.
- Fixed-size records turn a file into an array: record `i` is at `i * size`, computed in `off_t`.
- Writing past the end leaves a hole that reads as zeros and usually takes no disk space.
- Pipes, terminals and sockets cannot seek: those calls fail there with `ESPIPE`.

Next, [Explain errno](#/ex/explain-errno) looks closely at the error codes you have been passing back in this unit.

## Useful man pages

`man 2 lseek`, `man 2 pread`, `man 2 pwrite`, `man 2 read`, `man 2 write`
