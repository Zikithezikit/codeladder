# Count Lines

Write a tiny `wc`: count the lines, words and bytes of a file while reading it through a small fixed-size buffer. A program that works on a stream like this handles input of any size, even input that would never fit in memory.

## In this lesson

- Streaming: one buffer, reused for every chunk `read` returns
- Why the buffer size matters: every `read` is a trip into the kernel
- Chunk boundaries fall anywhere, so your state must live across reads
- What counts as a line and what counts as a word
- Who owns a descriptor: a function that is handed an `fd` versus one that opens a path

## Streaming through a buffer

In [Copy a File](#/ex/copy-file) each chunk went straight back out. This time you look inside each chunk, add up what you find, and keep only the totals.

```flow
[file or pipe] --read()--> [buf, 4096 bytes] --look at each byte--> [totals]
```

```call
n = read(fd, buf, sizeof buf)
n: bytes in this chunk; `0` at end of input, `-1` on error
fd: any open descriptor: a file, a pipe, the terminal
buf: one fixed buffer, reused for every chunk
sizeof buf: the chunk size you chose
```

The loop has the same shape as before: call `read`, look at the first `n` bytes of `buf` (the rest is stale), and go around again until `read` returns `0`. From a pipe, a chunk holds whatever has arrived so far, which can be a few bytes.

## How big a buffer?

You could read one byte at a time and get the same answer. But `read` is a system call: the CPU switches into the kernel, the kernel checks the descriptor, copies the bytes and switches back. That cost is paid per call, not per byte. A 4096-byte buffer pays it once for every 4096 bytes; a 1-byte buffer pays it for every byte.

A few kilobytes is plenty: bigger buffers save fewer and fewer calls. The same cost is why the C library's `fgetc` and `fread` keep their own buffer in user space and call `read` for a large block at a time.

## State that lives across reads

Chunk boundaries do not care about your data: one can fall in the middle of a word. Suppose the text `"kernel calls\n"` arrives in three reads:

```flow
[read 1: `ker`] --> [read 2: `nel ca`] --> [read 3: `ll\n`]
```

Count each chunk on its own and you find four words: `ker`, `nel`, `ca` and `ll`. The fix is to keep "am I inside a word?" in a variable declared before the loop, so each chunk continues where the last one stopped. The same goes for the last byte you saw: after the loop, it tells you whether the input ended in the middle of a line.

## Lines and words

A **line** here is text ended by `'\n'`, and a last line without a `'\n'` still counts. So you count the `'\n'` bytes, then add one if the input is not empty and its last byte is not `'\n'`. `"a\nb\n"` and `"a\nb"` both have 2 lines; an empty input has 0. (`wc -l` counts only the newlines, so it says 1 for `"a\nb"`.)

A **word** is a run of bytes that are not white space. Count where words start (a non-space byte after white space, or at the very start), not the spaces: runs of blanks must not add words.

```call
sp = isspace((unsigned char)b)
sp: nonzero for white space, `0` for any other byte
b: one byte from `buf`
unsigned char: turns bytes `0x80` to `0xff` into 128 to 255
```

`isspace` from `<ctype.h>` decides what white space is. In the default C locale that is space, `'\t'`, `'\n'`, `'\v'`, `'\f'` and `'\r'`. It takes an `int` that must be a valid `unsigned char` value (or `EOF`). A plain `char` is signed on x86 (not on ARM or RISC-V), so the UTF-8 bytes of a letter like `é` (`0xc3 0xa9`) come out negative there, and passing a negative value is undefined behavior. The cast fixes it. Those bytes are not white space, so they belong to the word around them.

## Demo: the longest line, chunk by chunk

This program reads standard input and reports how long its longest line is, and how many chunks it took. The first argument sets the chunk size, so you can watch the answer stay the same while the chunks change.

```c longest.c
/* longest.c: the length of the longest line on stdin,
 * read through a buffer whose size you choose. */
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    static char buf[65536];
    size_t size = sizeof buf;
    if (argc > 1)
        size = strtoul(argv[1], NULL, 10);
    if (size == 0 || size > sizeof buf) {
        fprintf(stderr, "usage: longest [1-65536]\n");
        return 2;
    }

    size_t cur = 0, best = 0; /* kept across reads */
    long chunks = 0;
    ssize_t n;
    while ((n = read(0, buf, size)) > 0) {
        chunks++;
        for (ssize_t i = 0; i < n; i++) {
            if (buf[i] != '\n') {
                cur++;
            } else {
                if (cur > best)
                    best = cur;
                cur = 0;
            }
        }
    }
    if (n == -1) {
        perror("longest: read");
        return 1;
    }
    if (cur > best) /* a last line with no '\n' */
        best = cur;
    printf("longest line: %zu bytes\n", best);
    printf("chunks: %ld\n", chunks);
    return 0;
}
```

1. `buf` is `static`, so its 64 KiB stay off the stack. `read` never gets more than `size` bytes, so a small chunk size just uses the front of `buf`.
2. `cur`, the length of the line being read, is declared before the loop. That is what lets a line start in one chunk and end in the next.
3. The inner loop stops at `n`, not at `size`: a short chunk leaves old bytes behind it in `buf`.
4. A `'\n'` closes the current line: compare it with the best so far, then start again at `0`.
5. After the loop, `n == -1` means an error. Otherwise the input has ended, and a last line with no `'\n'` has not been compared yet, so the program does that now.

Compile it and try it. The third command writes its line in two pieces with a pause between them, so the pipe delivers two chunks. (In the Linux in this page, which is emulated, the `time ./longest 1` run takes about 20 seconds.)

```console
$ gcc -Wall -Wextra -o longest longest.c
$ printf 'short\na much longer line\nend' | ./longest
longest line: 18 bytes
chunks: 1
$ printf 'short\na much longer line\nend' | ./longest 4
longest line: 18 bytes
chunks: 7
$ (printf 'abc'; sleep 0.2; printf 'def\n') | ./longest
longest line: 6 bytes
chunks: 2
$ seq 200000 > nums.txt
$ time ./longest < nums.txt
longest line: 6 bytes
chunks: 20

real	0m0.009s
user	0m0.006s
sys	0m0.003s
$ time ./longest 1 < nums.txt
longest line: 6 bytes
chunks: 1288895

real	0m0.883s
user	0m0.419s
sys	0m0.464s
$ ./longest < /etc
longest: read: Is a directory
```

Every run finds the same answer. With a 1-byte buffer the program makes over a million system calls and takes far longer, much of it as `sys`, time spent in the kernel. Your times will differ, but the gap stays large.

## Who owns a descriptor

The demo never opened anything: the shell did. The exercise splits the work the same way, into two functions:

```flow
[`count_file`] --open()--> [fd] --lends fd--> [`count_fd`]
[`count_fd`] --returns totals--> [`count_file`] --close()--> [fd]
```

```call
fd = open(path, O_RDONLY)
fd: a new descriptor, or `-1` with `errno` set
path: the file to count
O_RDONLY: reading only; no mode needed
```

The rule: whoever opens a descriptor closes it. `count_fd` is lent an open `fd`. It reads from that descriptor's current position, so a caller that has already read a header gets only the rest counted, and it leaves `fd` open for the caller. `count_file` opened its descriptor, so it closes it, on success and on failure. When `count_fd` fails, save `errno` before `close` and put it back afterwards, as in the last lesson.

## Your turn

```c
struct counts {
    size_t lines;
    size_t words;
    size_t bytes;
};

int count_fd(int fd, struct counts *counts);
int count_file(const char *path, struct counts *counts);
```

`count_fd` reads from the already open descriptor `fd`, from its current position until end of file, and fills in `*counts`:

- `bytes`: every byte read.
- `lines`: the number of `'\n'` bytes, plus one if the input does not end with `'\n'` (a last line without a newline is still a line). So `"a\nb\n"` and `"a\nb"` both have 2 lines, and an empty input has 0.
- `words`: runs of characters that are not white space, where white space is what `isspace` says: space, `'\t'`, `'\n'`, `'\v'`, `'\f'` and `'\r'`. Every other byte is part of a word, including the bytes from `0x80` to `0xff` that UTF-8 uses for letters such as `é`.

Read through a fixed-size buffer, such as `char buf[4096]`. Do not load the whole input into memory. `count_fd` must not close `fd`: it belongs to the caller.

`count_file` opens `path`, counts it with `count_fd`, and closes it again.

Both return `0` on success, and `-1` on failure with `errno` still set by the system call that failed: for example `EBADF` when `count_fd` gets a descriptor that is not open, `ENOENT` when `count_file` gets a missing file, and `EISDIR` when it gets a directory (which opens fine, but cannot be read).

The tests count small, empty and blank-line files, a last line with no newline, runs of mixed white space, UTF-8 words, a 240 KB file whose words cross buffer boundaries, and pipe data that arrives split in the middle of words. They also check that `count_fd` starts at the current position and leaves `fd` open, that `count_file` closes its descriptor (also after `EISDIR`), and that `EBADF`, `ENOENT` and `EISDIR` come back correctly.

## Things to know

- The tests fill `*counts` with garbage before the call, so set every field, including the ones that end up `0`.
- `count_file` is a thin wrapper: open, call `count_fd`, close. If `count_fd` fails, save `errno` before `close`, which could change it.
- A directory opens fine with `O_RDONLY`; the first `read` fails with `EISDIR`. That is a failure of `count_fd`, so `count_file` must still close the descriptor before it returns.

## Summary

- Stream data through one fixed buffer: `read` a chunk, look at its first `n` bytes, repeat until `read` returns `0`.
- Every `read` is a system call with a fixed cost, so read in chunks of a few kilobytes, never a byte at a time.
- Chunk boundaries fall anywhere. Keep state such as "inside a word" and "last byte seen" in variables that outlive one `read`.
- A last line without `'\n'` still counts, and `isspace` needs an `unsigned char` value.
- Whoever opens a descriptor closes it. A function that is lent an `fd` reads from its current position and leaves it open.

Next, [Append to a Log](#/ex/append-log) opens a file so that every `write` lands at its end.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 close`, `man 3 isspace`, `man 1 wc`
