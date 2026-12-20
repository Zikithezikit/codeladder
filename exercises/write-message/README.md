# Write a Message

Write `write_message`, which saves a string to a file. It is the smallest useful program built from the three system calls under every file operation: `open`, `write` and `close`.

## Instructions

```c
int write_message(const char *path, const char *message);
```

- Open `path` for writing. Create the file if it does not exist, with permissions `0644`, and truncate it (make it empty) if it does.
- Write the bytes of `message`, without its terminating `'\0'`. Do not add a newline: afterwards the file holds exactly `message`.
- Close the file descriptor, also when something went wrong after `open` succeeded (for example when `write` fails with `ENOSPC` because the disk is full).
- Return `0` on success. On failure return `-1`, with `errno` still set by the system call that failed.

## Things to know

- `open` returns a **file descriptor**: a small non-negative `int` that names the open file in your process. On failure it returns `-1` and sets `errno` (for example `ENOENT` when a directory in the path does not exist, `EISDIR` when the path is a directory, `EACCES` when you lack permission).
- The flags say what you want: `O_WRONLY` to write, `O_CREAT` to create the file if it is missing, `O_TRUNC` to empty an existing one. Combine them with `|`.
- With `O_CREAT`, `open` takes a third argument, the permission bits of the new file, such as `0644` (an octal number: owner read+write, everyone else read). Forget it and the file gets whatever garbage happens to be there.
- The kernel removes the bits in your process's **umask** from that mode. With the usual umask `022`, `0644` stays `0644`; with umask `077` you get `0600`. With umask `0` nothing is removed, so the file gets exactly the mode you passed. The tests use that to check you passed `0644` and not, say, `0666` (which umask `022` would also turn into `0644`). The mode is only used when the file is created: an existing file keeps its permissions.
- `write(fd, buf, n)` returns how many bytes it wrote. For a regular file that is normally all `n`, but the API allows fewer, so check the result and write the rest if needed.
- `write` can fail even though `open` worked: `ENOSPC` means the disk is full. The special file `/dev/full` behaves like a full disk (every `write` to it fails with `ENOSPC`), so the tests use it to check your error path.
- Every process can have only a limited number of open descriptors. A function that forgets to `close` leaks one on every call; the tests check that you close yours.

## Useful man pages

`man 2 open`, `man 2 write`, `man 2 close`, `man 2 umask`, `man 3 errno`
