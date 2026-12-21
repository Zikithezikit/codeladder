# Talk Through a Named Pipe

Write three functions that let two unrelated processes talk through a FIFO, a pipe with a name in the file system. Unlike `pipe()`, a FIFO does not need a common parent: any process that knows the path can open it.

## In this lesson

- What a FIFO is: an ordinary pipe that you reach through a path
- Creating one with `mkfifo`, and what `EEXIST` means
- Why `open` on a FIFO waits for the other side
- How the reader learns that the message is complete
- Deciding who creates the FIFO, with `stat` and `S_ISFIFO`

## A pipe with a name

The pipes from the last three lessons have one limit: they have no name. To get hold of one, a process inherits its descriptors through `fork`, so both sides must descend from the process that called `pipe()`. Two programs started separately, say a server and a client launched from two terminals, cannot share one that way.

A FIFO ("first in, first out", also called a named pipe) fixes that. It is an entry in a directory, like a file, so any process that can see the path can open it. Once both sides have it open, it behaves exactly like the pipes you already know:

```flow
[writer process] --open(path)--> {FIFO in a directory} <--open(path)-- [reader process]
[writer process] --write()--> {kernel pipe buffer} --read()--> [reader process]
```

The name is only a meeting point. The bytes never touch the disk: they pass through a buffer inside the kernel, just as with `pipe()`. `ls -l` marks a FIFO with a `p` as the first character, and its size is always `0`.

## Creating a FIFO

```call
r = mkfifo(path, 0600)
r: `0` on success, `-1` with `errno` set
path: where the new FIFO goes
0600: permissions, `rw-------`, minus the umask
```

`mkfifo` only creates the directory entry. It opens nothing and returns no descriptor. As with `open`, the mode is filtered by the umask.

If anything at all already exists at `path`, a regular file, a directory, a symbolic link or an older FIFO, `mkfifo` fails with `EEXIST` and leaves it alone. A missing directory in the path gives `ENOENT`. The FIFO stays in its directory, even after every process has closed it, until someone calls `unlink`. The shell has the same tool as a command: `mkfifo inbox`.

## Opening waits for the other side

You open a FIFO with plain `open`, for reading or for writing:

```call
fd = open(path, O_RDONLY)
fd: a descriptor on the read side, or `-1`
path: the FIFO's name
O_RDONLY: this process will read
```

Here is the surprise: this `open` **blocks**. Opening for reading waits until some process opens the FIFO for writing, and opening with `O_WRONLY` waits until a reader shows up. Neither side has to know which one arrives first. Whichever comes first simply waits in `open`, and both calls return together once the second one arrives:

```flow
[reader: open(O_RDONLY)] --waits--> {FIFO} <--waits-- [writer: open(O_WRONLY)]
```

After that, the usual pipe rules hold, and they keep the two sides loosely in step. A `read` on an empty FIFO waits for data. A `write` into a full one (64 KiB by default on Linux) waits until the reader takes some out. That is how a message much bigger than the buffer still gets through: it flows in pieces while both sides run.

## End of file

The reader cannot tell from the data where a message ends. It finds out from `read`:

```call
n = read(fd, buf, size)
n: bytes read; `0` once every writer closed
fd: the read side of the FIFO
buf: where the bytes go
size: the most to read
```

`read` returns `0` only when no process has the FIFO open for writing any more. So the writer's `close` is part of the protocol: it says "that was all". A writer that forgets to close leaves the reader waiting forever.

## Demo: count the lines a shell sends

This program creates a FIFO at the path you give it, waits for a writer, and counts the lines and bytes that arrive. The writer is not a C program at all: it is the shell's `>` redirection, which opens the path like any other file.

```c tally.c
/* tally.c: make a FIFO, wait for a writer, count lines. */
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc != 2) {
        fprintf(stderr, "usage: tally PATH\n");
        return 2;
    }
    const char *path = argv[1];

    if (mkfifo(path, 0600) == -1) {
        perror("tally: mkfifo");
        return 1;
    }
    fprintf(stderr, "tally: waiting for a writer\n");
    int fd = open(path, O_RDONLY);
    if (fd == -1) {
        perror("tally: open");
        unlink(path);
        return 1;
    }

    char buf[4096];
    long lines = 0, bytes = 0;
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf)) > 0) {
        bytes += n;
        for (ssize_t i = 0; i < n; i++)
            lines += buf[i] == '\n';
    }
    if (n == -1)
        perror("tally: read");
    close(fd);
    unlink(path);
    printf("tally: %ld lines, %ld bytes\n", lines, bytes);
    return n == -1;
}
```

1. `mkfifo` creates the FIFO. Any failure stops the program, `EEXIST` included, so it never reads from a file that happens to be at `path`.
2. The message on standard error is printed just before `open`, because `open` is where the program will sit until a writer arrives.
3. The loop is the same read loop as for a file. It ends when `read` returns `0`, which here means the writer closed its end.
4. `unlink` removes the name when the program is done. Without it, `inbox` would stay in the directory after the program ends.

Start it in the background, look at the FIFO while it waits, then write to it from the shell. Note the second run, where a regular file is in the way:

```console
$ gcc -Wall -Wextra -o tally tally.c
$ ./tally inbox & sleep 1
[1] 26328
tally: waiting for a writer
$ stat -c "%A %F" inbox
prw------- fifo
$ printf 'red\ngreen\nblue\n' > inbox; wait
tally: 3 lines, 15 bytes
$ ls inbox
ls: cannot access 'inbox': No such file or directory
$ echo 'keep me' > notes.txt
$ ./tally notes.txt
tally: mkfifo: File exists
$ cat notes.txt
keep me
```

The `sleep 1` gives `tally` time to create the FIFO. Without it, the shell might run the next command first. The shell's `>` opened `inbox` like a file. `tally` was already waiting in `open`, so both opens returned together, and `tally` printed its count only after the shell closed `inbox` again.

## Who creates the FIFO?

`tally` insists on creating the FIFO itself. In a real conversation either side may start first, so both try to create it, and one of them gets `EEXIST`. That is fine if what exists is a FIFO, and wrong if it is a regular file or a directory. To find out, ask `stat`:

```call
r = stat(path, &st)
r: `0` on success, `-1` with `errno` set
path: the name to look up
&st: a `struct stat` to fill in
```

`S_ISFIFO(st.st_mode)` is true for a FIFO. `stat` follows symbolic links, so a link that points to a FIFO counts as a FIFO too.

## Your turn

```c
int make_fifo(const char *path);
int fifo_send(const char *path, const char *msg, size_t len);
ssize_t fifo_receive(const char *path, char *buf, size_t size);
```

`make_fifo` makes sure a FIFO exists at `path`:

- Create it with `mkfifo(path, 0600)` and return `0`.
- If `mkfifo` fails with `EEXIST`, something is already at `path`. Check what it is with `stat`. If it is a FIFO (`S_ISFIFO`), that is fine: return `0`. If it is anything else, return `-1` with `errno` set to `EEXIST`.
- Any other failure (for example `ENOENT` when the directory does not exist): return `-1`, with `errno` set by the call that failed.

`fifo_send` calls `make_fifo`, opens the FIFO for writing, writes all `len` bytes of `msg`, and closes it. Return `0` on success, `-1` with `errno` set on failure.

`fifo_receive` calls `make_fifo`, opens the FIFO for reading, reads into `buf` until end of file or until `size` bytes are stored, and closes it. Return the number of bytes stored (no `'\0'` is added), or `-1` with `errno` set on failure.

The tests run the sender and the receiver in two processes, with and without a FIFO created beforehand, send an empty message and one of 200 KB, and check that a regular file at `path` is never written to. They also check that `make_fifo` accepts a symbolic link to a FIFO and refuses a directory, that `fifo_send` waits until a reader opens the FIFO, and that both functions close the FIFO when they are done.

## Things to know

- Open the FIFO with `O_WRONLY` or `O_RDONLY`. On Linux `O_RDWR` does not block, but a process that holds both ends no longer meets the other side: its reads never see end of file, and a message it writes before any reader shows up can be lost.
- `O_NONBLOCK` makes `open` return at once instead of waiting. You do not need it here: the waiting is how the two sides meet.
- Both sides may call `mkfifo` at about the same time. One of them wins, the other gets `EEXIST`. That is not an error as long as what exists is a FIFO.
- A 200 KB message does not fit in the pipe buffer, and `write` and `read` may each move only part of it. Loop on both, as in [Copy a File](#/ex/copy-file).
- When the reader's `buf` is full, stop reading and close, even if the writer had more to say.

## Summary

- A FIFO is a pipe with a name. Unrelated processes meet through its path, and the data goes through the kernel, never the disk.
- `mkfifo(path, mode)` creates it, with the mode filtered by the umask. It fails with `EEXIST` if anything is already at `path`. The name stays until `unlink`.
- `open` on a FIFO waits until the other side opens it too, so the reader and the writer meet there.
- `read` returns `0` only after every writer has closed. The writer's `close` marks the end of the message.
- `stat` and `S_ISFIFO` tell an existing FIFO apart from a file that is in the way.

Next, [A Counter Shared Between Processes](#/ex/shared-counter) lets processes share memory itself instead of sending bytes through a pipe.

## Useful man pages

`man 3 mkfifo`, `man 7 fifo`, `man 2 stat`, `man 2 open`, `man 2 read`, `man 2 write`
