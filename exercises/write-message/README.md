# Write a Message

Write `write_message`, which saves a string in a file, using the three system calls under every file operation: `open`, `write` and `close`. First, though, you'll see where system calls fit and how they report failure, because every later lesson builds on that.

## In this lesson

- Kernel space and user space, and what a system call is
- How a system call reports failure: `-1` and `errno`
- Files and file descriptors: the numbers that name open files
- Opening a file for writing: the flags, the mode and the umask
- Writing bytes with `write`, and giving the descriptor back with `close`

## Kernel space and user space

The **kernel** is the core of Linux. It manages memory, schedules processes, runs the file systems and the network, and drives the hardware. It runs with the processor in a privileged mode: this is **kernel space**.

Everything else, from the shell to your programs, runs in **user space**, in an unprivileged mode. A user-space program can't touch the disk or another process's memory. When it needs something only the kernel can do, it asks through one of a few hundred fixed entry points, the **system calls**.

```flow
[your program] --calls `write()`--> [C library] --system call--> {kernel}
{kernel} --> [disk, terminal, network]
```

You don't make the jump yourself. The C library (glibc on most desktops, musl on this website) has a small wrapper function for almost every system call you'll need. The `write` you call in C is that wrapper: it puts the arguments where the kernel expects them, runs the instruction that switches the processor into kernel mode, and hands back the answer.

Not every library function is a system call. `strlen` never enters the kernel. `printf` formats and buffers its text in user space, and calls `write` only to push the bytes out. The manual keeps them apart: section 2 documents system calls (`man 2 write`), section 3 library functions (`man 3 printf`). Type either command in a terminal, on this website or on your own Linux, to read its page; `q` closes it.

## When a system call fails

C has no exceptions. Most system calls return `-1` on failure and store a number that says why in **`errno`**, a variable declared in `<errno.h>`. Each reason has a name: `ENOENT` (no such file or directory), `EACCES` (permission denied), `ENOSPC` (no space left on the device). Compare against the names, never the raw numbers.

So checking takes two steps. First test the return value. Only if it says "failed" is `errno` meaningful: a successful call doesn't reset it, so an old value may still be there. Read it right after the failure, before another call can change it.

```c
int fd;
if ((fd = open(path, O_RDONLY)) == -1) {
    perror(path);   /* prints "path: <reason>" */
    return 1;
}
```

This "assign, then test" form is common in C. The inner parentheses matter: without them, `fd` would get the result of the comparison, `0` or `1`. `perror` prints your text, a colon and a message for `errno`; the wording differs between glibc and musl.

Almost any system call can fail, so check every one. A program that ignores the results keeps going after the first failure, quietly doing nothing, and never says why.

## Files and file descriptors

To the kernel, a regular file is a sequence of bytes with a name and permissions. Lines and records are just bytes your program interprets. To work on a file you first `open` it. The kernel adds an entry to your process's table of open files and gives you its index: a small non-negative `int` called a **file descriptor**. Every later call names the file by that number.

```flow
[your program] --fd 3--> {kernel: table of open files} --> [notes.txt on disk]
```

Every program starts with three descriptors already open: `0` (standard input), `1` (standard output) and `2` (standard error). `open` always hands out the lowest free number, so the first file a program opens usually gets `3`.

A process may only have so many descriptors open at once. When the process exits, the kernel closes them all, but a function that forgets to `close` leaks one on every call, until `open` fails.

## Opening a file for writing

```call
fd = open(path, flags, mode)
fd: the new descriptor, or `-1` with `errno` set
path: the file's name, relative or absolute
flags: what you want to do with the file
mode: permissions, used only if the file is created
```

The flags are single bits, combined with `|`, C's bitwise OR. To replace a file's contents you need three of them:

```call
flags = O_WRONLY | O_CREAT | O_TRUNC
flags: one `int` holding all three bits
O_WRONLY: open for writing only
O_CREAT: create the file if it is missing
O_TRUNC: if it exists, make it empty first
```

Without `O_TRUNC`, writing a short text over a long file leaves the old file's tail after it. Without `O_CREAT`, `open` fails with `ENOENT` when the file doesn't exist yet.

With `O_CREAT`, `open` needs its third argument. Write the mode in octal, with the leading `0`: `0644` means read and write for the owner, read only for everyone else. The kernel then removes the bits that are set in your process's **umask**, so the new file gets `mode & ~umask`:

- mode `0644`, umask `022`: the file gets `0644`
- mode `0666`, umask `022`: also `0644`
- mode `0644`, umask `077`: `0600`, private to you
- mode `0644`, umask `0`: exactly `0644`

The mode only matters when `O_CREAT` really creates the file. An existing file keeps the permissions it has.

## Writing and closing

```call
n = write(fd, buf, count)
n: bytes written, maybe fewer than `count`; `-1` on error
fd: the descriptor to write to
buf: the address of the first byte
count: how many bytes to write
```

`write` copies raw bytes. It knows nothing about strings: it neither stops at a `'\0'` nor adds a newline, so the count is yours to get right. It returns how many bytes it wrote, as an `ssize_t`, a signed type that can also hold `-1`. To a regular file it normally writes all `count` bytes, but the interface allows fewer, so a careful program checks `n` and writes the rest.

The manual page writes the prototype as `ssize_t write(size_t count; int fd, const void buf[count], size_t count);`. The `size_t count;` at the start isn't another argument. It only announces the name used in `buf[count]`, which says that the buffer holds `count` bytes.

A successful `open` doesn't mean the writes will work: `write` fails with `ENOSPC` when the disk is full, for example.

```call
r = close(fd)
r: `0`, or `-1` with `errno` set
fd: the descriptor to give back
```

After `close`, the number is free and a later `open` may hand it out again.

## Demo: a table of squares in a file

This program creates the file named on its command line and fills it with a table of squares, one `write` per line, checking every call.

```c squares.c
/* squares.c: save a table of squares in a file. */
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc != 3) {
        fprintf(stderr, "usage: squares FILE COUNT\n");
        return 2;
    }
    int count = atoi(argv[2]);

    int flags = O_WRONLY | O_CREAT | O_TRUNC;
    int fd = open(argv[1], flags, 0640);
    if (fd == -1) {
        perror(argv[1]);
        return 1;
    }
    printf("%s is open as descriptor %d\n", argv[1], fd);

    for (int i = 1; i <= count; i++) {
        char line[40];
        int len = snprintf(line, sizeof line,
                           "%d squared is %d\n", i, i * i);
        if (write(fd, line, len) == -1) {
            perror("write");
            return 1;
        }
    }

    if (close(fd) == -1) {
        perror("close");
        return 1;
    }
    return 0;
}
```

1. `<fcntl.h>` declares `open` and its `O_` flags; `<unistd.h>` declares `write` and `close`.
2. The mode `0640` gives the owner read and write, the group read, and others nothing, before the umask.
3. If `open` fails, `perror` names the file and the reason. There's no descriptor to close.
4. `snprintf` returns the length of the line it formatted. That length, not `sizeof line`, goes to `write`, so no unused bytes of the buffer end up in the file.
5. The demo only checks for `-1`. Its lines are tiny; code that writes more should also handle a short count.
6. When `write` fails, `main` returns without `close`. That's fine here, because the process ends and the kernel closes everything. A function that returns to its caller can't rely on that.

Compile it, run it, and check what it wrote. Then make it fail: a directory that doesn't exist, and `/dev/full`, a device on which every write fails as if the disk were full.

```console
$ gcc -Wall -Wextra -o squares squares.c
$ ./squares table.txt 3
table.txt is open as descriptor 3
$ cat table.txt
1 squared is 1
2 squared is 4
3 squared is 9
$ stat -c '%a %n' table.txt
640 table.txt
$ ./squares table.txt 1
table.txt is open as descriptor 3
$ cat table.txt
1 squared is 1
$ (umask 077; ./squares private.txt 2)
private.txt is open as descriptor 3
$ stat -c '%a %n' private.txt
600 private.txt
$ ./squares nowhere/table.txt 3
nowhere/table.txt: No such file or directory
$ ./squares /dev/full 3; echo "exit status $?"
/dev/full is open as descriptor 3
write: No space left on device
exit status 1
```

The file got descriptor `3`, as predicted. The second run left one line, not three: that's `O_TRUNC`. The umask `077` turned `0640` into `0600`. And `/dev/full` opened without complaint; the failure came with the first `write`.

## Your turn

```c
int write_message(const char *path, const char *message);
```

- Open `path` for writing. Create the file if it does not exist, with permissions `0644`, and truncate it (make it empty) if it does.
- Write the bytes of `message`, without its terminating `'\0'`. Do not add a newline: afterwards the file holds exactly `message`. Check how many bytes `write` wrote, and write the rest if it was fewer.
- Close the file descriptor, also when something went wrong after `open` succeeded (for example when `write` fails with `ENOSPC` because the disk is full).
- Return `0` on success. On failure return `-1`, with `errno` still set by the system call that failed.

The tests write a short message, an empty one and a 200,000-byte one, overwrite a longer file, check the new file's mode under umask `0` and `077` and that an existing file keeps its mode, count your open descriptors, and expect `ENOENT`, `EISDIR`, `ENOSPC` and `EACCES` (leaving a read-only file untouched).

## Things to know

- `open` reports the problems the tests try: `ENOENT` when a directory in the path does not exist, `EISDIR` when the path is a directory, `EACCES` when you lack write permission on the file.
- An empty message isn't an error: the result is an empty file.
- The tests set the umask to `0` and check for exactly `0644`. That catches `0666`, which the usual umask `022` would also turn into `0644`. Forget the mode argument altogether and the file gets whatever value happens to be in its place.
- The tests use `/dev/full` as `path`: `open` works, and every `write` to it fails with `ENOSPC`.
- `close` is a system call too, and on an error path it could change `errno` before you return. Save `errno` in a local variable before you close, and put it back afterwards.

## Summary

- Your programs run in user space and ask the kernel for services through system calls, using the C library's wrappers.
- Most system calls return `-1` on failure and set `errno`. Check every return value, and read `errno` only after a failure.
- `open` returns a file descriptor, the lowest free number. `O_WRONLY | O_CREAT | O_TRUNC` gives you an empty file to write, created with `mode & ~umask` if it was missing.
- `write` sends raw bytes and returns how many it wrote, possibly fewer than asked. `close` frees the descriptor; forgetting it leaks one per call.

Next, [Read a Whole File](#/ex/read-file) opens a file for reading and brings its bytes back into memory with `read`.

## Useful man pages

`man 2 open`, `man 2 write`, `man 2 close`, `man 2 umask`, `man 3 errno`, `man 3 perror`
