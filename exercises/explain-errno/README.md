# Explain errno

When a system call fails, it returns `-1` and leaves the reason in `errno`. Write two small functions that read `errno` correctly and turn it into a message a person can understand.

## Instructions

```c
int try_open(const char *path, int flags);
void print_error(const char *context);
```

`try_open` calls `open(path, flags, 0644)`. If that succeeds, it closes the descriptor and returns `0`. If it fails, it returns the error number that `open` left in `errno`, such as `ENOENT`. (This "return the error number" style is what the `pthread_*` functions use.) Always pass the mode. When `flags` include `O_CREAT`, `open` gives a new file that mode (minus the umask); without it, the file gets whatever value happens to be left in a register or on the stack.

`print_error` is your own `perror`. It writes one line describing the current value of `errno` to standard error:

- `"<context>: <message>\n"`, where `<message>` is `strerror(errno)`, for example `config.txt: No such file or directory`.
- Just `"<message>\n"` if `context` is `NULL` or the empty string.
- When `print_error` returns, `errno` must have the value it had when it was called, even if writing to standard error failed.

## Things to know

- `errno` is only meaningful right after a call that **reported** a failure (usually by returning `-1` or `NULL`). Successful calls do not reset it to `0`, and are even allowed to change it. Never use `errno` to decide *whether* something failed; use the return value.
- Any call you make, even `printf` or `close`, may overwrite `errno`. If you need the value later, copy it into a local variable first: `int saved = errno;`. To hand it back unchanged, restore it at the end: `errno = saved;`.
- Error numbers are small positive constants from `<errno.h>`: `ENOENT` (no such file), `EACCES` (permission denied), `ENOTDIR` (a path component is not a directory), `EISDIR` (opening a directory for writing), `EEXIST` (`O_CREAT | O_EXCL` on a file that already exists), and many more. `man 3 errno` lists them.
- `strerror(err)` returns a human-readable description. The exact text differs between C libraries (glibc and musl word some messages differently), so programs and tests must compare error **numbers**, never message strings.
- Standard error is file descriptor `2` (`STDERR_FILENO`); the `stderr` stream writes to it unbuffered, so messages appear immediately. You can write to it with `fprintf(stderr, ...)`, `dprintf(2, ...)`, or `write(2, ...)`.
- If descriptor 2 is closed, writing to it fails with `EBADF`, which changes `errno`. The tests check this case.

## Useful man pages

`man 3 errno`, `man 3 strerror`, `man 3 perror`, `man 2 open`, `man 3 fprintf`
