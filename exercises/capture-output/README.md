# Capture a Command's Output

Write `capture_output`, which runs a command and collects what it prints, the way the shell's `$(command)` does. It combines everything so far: a pipe, `fork`, `dup2` and `exec`.

## Instructions

```c
ssize_t capture_output(char *const argv[], char *buf, size_t size, int *status);
```

1. Create a pipe and `fork`.
2. In the child: make the pipe's write end the standard output with `dup2`, close both original pipe ends, and run the program with `execvp(argv[0], argv)`. `execvp` searches `PATH`, like the shell. If `exec` fails, end the child with `_exit(127)`. Leave standard input and standard error alone.
3. In the parent: close the write end, then `read` from the read end until `read` returns `0`. Store the first `size` bytes in `buf` (do not add a `'\0'`). Keep reading after `buf` is full, and throw those bytes away.
4. Close the read end and wait for the child. If `status` is not `NULL`, store there what the shell would put in `$?`: the exit code if the command exited, or `128` plus the signal number if a signal killed it.

Return the total number of bytes the command wrote, even when that is more than `size`. On failure return `-1`, with `errno` set by the call that failed: `EMFILE` from `pipe` when no file descriptors are left (then no child must be started), or `EAGAIN` from `fork` (then close both pipe ends before returning).

The tests run `echo`, `printf`, `cat` and `sh -c`, check the exit status and death by signal, a missing program (`127`, and nothing flushed twice), output much larger than the pipe buffer, that the command holds no descriptor for the pipe besides its standard output, that no pipe end or child is left behind, and both failures above.

## Things to know

- A pipe holds 64 KiB by default. A command that writes more blocks in `write` until someone reads. So read first and wait second: calling `waitpid` before reading everything deadlocks as soon as the output is large, and so does stopping to read when `buf` is full.
- `read` returns `0` only when every write end is closed. The parent must close its copy of the write end right after `fork`, or it waits forever for data that only it could send.
- After `dup2(fds[1], STDOUT_FILENO)` the child has two descriptors for the same pipe end. Close `fds[1]` so the command sees exactly one.
- If `exec` fails, the child is still a copy of your program, with copies of its `stdio` buffers. `exit` would flush them a second time; `_exit` does not.
- `127` is the shell's convention for "command not found". Decode the wait status with `WIFEXITED`/`WEXITSTATUS` and `WIFSIGNALED`/`WTERMSIG`, as in `run-command`.

## Useful man pages

`man 2 pipe`, `man 2 dup2`, `man 3 execvp`, `man 2 read`, `man 2 waitpid`, `man 7 pipe`
