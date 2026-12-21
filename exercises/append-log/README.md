# Append to a Log

Write the two functions behind every log file: open it for appending, and add one line at a time. With the `O_APPEND` flag, several descriptors and even several processes can write to the same log at once without ever overwriting each other's lines.

## Instructions

```c
int open_log(const char *path);
int log_line(int fd, const char *line);
```

`open_log` opens `path` for writing in append mode (`O_APPEND`). It creates the file if it does not exist, with permissions `0644` (exactly: the tests set the umask to `0`), and keeps the existing contents if it does. It returns the new file descriptor, or `-1` with `errno` set by `open`.

`log_line` appends `line` followed by a `'\n'` to the log open on `fd`:

- Write the line and its newline with **one** `write` call (build `"line\n"` in a buffer first), so another writer can never land between the two. Lines can be of any length, so do not use a fixed-size buffer. `dprintf` and `fprintf` do not promise a single `write`: with a long line they may make several. (If that `write` writes fewer bytes than you asked for, which on a regular file happens only when something goes wrong, such as a full disk, write the rest with more calls, as in `copy-file`.)
- If `line` itself contains a `'\n'`, write nothing, set `errno` to `EINVAL` and return `-1`. One call, one line.
- Do not close `fd`: the caller keeps using it.
- Return `0` on success, `-1` on failure with `errno` set by the call that failed.

## Things to know

- Every open file description has its own **file offset**: the position where the next `read` or `write` happens, which then moves past the bytes transferred. Two descriptors from two `open` calls on the same file have separate offsets, both starting at `0`, so without `O_APPEND` they overwrite each other.
- With `O_APPEND`, the kernel moves the offset to the current end of the file right before **every** `write`, as one step that no other writer can interrupt. That is what makes logs from many processes safe.
- Moving to the end yourself first (with `lseek`, coming up next) is not the same: another process can append in the gap between your two calls, and you overwrite its line.
- A file or a pipe cannot show how many `write` calls produced its bytes, but a datagram socket can: it keeps the data of each `write` as a separate message. The tests use one to check that `log_line` makes exactly one call.
- Your own functions can report errors the system-call way too: set `errno` to a code such as `EINVAL` ("invalid argument") and return `-1`.
- Writing to a descriptor that was opened read-only fails with `EBADF`, even though the descriptor itself is valid.

## Useful man pages

`man 2 open` (see `O_APPEND`), `man 2 write`, `man 2 close`, `man 3 errno`
