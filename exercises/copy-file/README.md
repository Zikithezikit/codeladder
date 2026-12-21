# Copy a File

Write `copy_file`, a small version of `cp`, using only the low-level system calls `open`, `read`, `write` and `close`.

## Instructions

```c
int copy_file(const char *src, const char *dst);
```

- Open `src` for reading first. If that fails, return without creating `dst`.
- Open `dst` for writing. Create it if it does not exist, with permissions `0644` (the kernel applies your umask), and truncate it if it does.
- Copy the data in chunks: `read` into a buffer, then `write` what you read. Files can be bigger than any buffer, so loop until `read` returns `0`, which means end of file.
- Return `0` on success. On failure (for example `ENOSPC` when the disk is full) return `-1`, with `errno` still set by the call that failed.
- Close every file descriptor you opened, on the error paths too. The tests check that none is left open.

## Things to know

- `read(fd, buf, n)` may return **fewer** than `n` bytes. That is normal, not an error, and not the end of the file: a pipe hands over only what has been written so far. Use the return value, not `n`, and stop only when `read` returns `0`. The tests copy from a pipe whose data arrives in pieces.
- `write` may also write fewer bytes than you asked for. A correct copy keeps writing until the whole chunk is out. It can also fail: the special file `/dev/full` acts like a full disk (every `write` fails with `ENOSPC`), so the tests use it as `dst` to check your error path.
- Calling `close` on an error path can overwrite `errno`. Save it first (`int saved = errno;`) and restore it before returning.
- Opening a directory with `O_RDONLY` works; the error (`EISDIR`) only shows up when you `read` from it.
- The mode you pass to `open` with `O_CREAT` is filtered by the process's umask. The tests set the umask to `0`, so the new file gets exactly the mode you pass: use `0644`.

## Useful man pages

`man 2 open`, `man 2 read`, `man 2 write`, `man 2 close`, `man 3 errno`
