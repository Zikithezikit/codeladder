# Redirect Standard Output

When a shell runs `cmd > out.txt`, it makes descriptor 1 of `cmd` point at the file before the program even starts. Write `redirect_stdout`, which does the same inside a running program for the duration of one function call, then puts the original standard output back.

## Instructions

```c
int redirect_stdout(const char *path, void (*callback)(void *arg), void *arg);
```

1. Open `path` for writing: create it with permissions `0644` if needed (exactly `0644`: the tests set the umask to `0`), truncate it if it exists.
2. Make descriptor 1 refer to that file, keeping a way back to the original standard output.
3. Call `callback(arg)`. Everything it writes to standard output, with `write(1, ...)` or with `printf`, must end up in the file.
4. Make descriptor 1 refer to the original standard output again.

Also:

- Output that `printf` buffered **before** the call must go to the original standard output, not into the file. Output the callback buffered must go into the file, not after it.
- Close every extra descriptor you created. Afterwards the same descriptors are open as before.
- Return `0` on success. On failure return `-1` with `errno` set by the call that failed. If the file cannot be opened, do not call the callback and leave standard output alone.
- The callback may call `redirect_stdout` itself; that nested redirection must work too.

## Things to know

- Every process starts with three descriptors: `0` standard input, `1` standard output, `2` standard error. `printf`, `puts` and friends just write to descriptor 1. Make descriptor 1 refer to a different file and all of them follow.
- `dup(fd)` creates a new descriptor (the lowest free number) that refers to the same open file as `fd`. Use it to keep the original standard output alive while descriptor 1 points elsewhere.
- `dup2(oldfd, newfd)` makes `newfd` refer to the same open file as `oldfd`, closing whatever `newfd` referred to before. `dup2(fd, 1)` redirects standard output; `dup2(saved, 1)` restores it.
- After `dup2(fd, 1)` you have two descriptors for the file. Close `fd`; descriptor 1 keeps the file open. Close the saved copy after restoring, too.
- `stdout` keeps a buffer in your process's memory. When it writes to a pipe or a file, text stays there until the buffer fills up, a `fflush(stdout)`, or the program exits. Call `fflush(stdout)` before every switch, or text ends up in the wrong place.
- Child processes inherit descriptors. Output from a child that the callback starts lands in the file as well. The tests check this.

## Useful man pages

`man 2 dup`, `man 2 dup2`, `man 3 fflush`, `man 3 stdout`, `man 2 open`
