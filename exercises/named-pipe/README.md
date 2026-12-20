# Talk Through a Named Pipe

Write three functions that let two unrelated processes talk through a FIFO, a pipe with a name in the file system. Unlike `pipe()`, a FIFO does not need a common parent: any process that knows the path can open it.

## Instructions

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

- `open` on a FIFO **blocks**: opening for writing waits until some process opens it for reading, and the other way around. That is how the two sides meet. (`O_NONBLOCK` changes this, but you do not need it here.)
- Both sides may call `mkfifo` at about the same time. One of them wins, the other gets `EEXIST`. That is not an error as long as what exists is a FIFO.
- As with `pipe()`, `read` returns `0` (end of file) once every writer has closed the FIFO. Closing in `fifo_send` is what tells the receiver the message is complete.
- The FIFO itself stores no data on disk: the bytes go through the kernel, like an ordinary pipe. The name stays until someone calls `unlink`.
- `mkfifo`'s mode is filtered by the umask, like `open`'s.
- Open the FIFO with `O_WRONLY` or `O_RDONLY`. On Linux `O_RDWR` does not block, but a process that holds both ends no longer meets the other side: its reads never see end of file, and a message it writes before any reader shows up can be lost.

## Useful man pages

`man 3 mkfifo`, `man 7 fifo`, `man 2 stat`, `man 2 open`, `man 2 read`, `man 2 write`
