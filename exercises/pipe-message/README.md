# Send a Message Through a Pipe

Write `send_to_child`, which starts a child process and sends it a message through a pipe. Pipes are how the shell connects commands, and the rules you meet here (who closes which end, and when end of file happens) apply to every one of them.

## Instructions

```c
int send_to_child(const char *msg, size_t len, int (*reader)(int fd));
```

1. Create a pipe with `pipe(fds)`. `fds[0]` is the read end, `fds[1]` the write end.
2. `fork()` a child.
3. In the child: close the write end, call `reader(fds[0])`, and end the child with `_exit()`, using `reader`'s return value as the exit status. The child must never return from `send_to_child`.
4. In the parent: close the read end, write all `len` bytes of `msg` into the pipe, then close the write end. Closing it is how the child learns that the message is complete.
5. Wait for the child with `waitpid`.

Return the child's exit status (`0` to `255`). If the child was killed by a signal, return `128` plus the signal number, as the shell does. On failure return `-1`, with `errno` set by the call that failed:

- When no file descriptors are left, `pipe` fails with `EMFILE`, and no child must be started.
- When `fork` fails (`EAGAIN`), close both ends of the pipe.
- When `write` fails (`EPIPE` if the child closed the read end without reading everything), still close the write end and wait for the child, then return `-1` with `write`'s `errno`.

The tests check that the message arrives intact (also an empty one, and one of 256 KiB), that the child closes its copy of the write end, that it ends with `_exit` (unflushed `stdio` output must not be written twice), that the child is waited for, that the parent leaves no pipe end open, and the three failures above.

## Things to know

- `read` on a pipe returns `0` (end of file) only when **every** write end is closed, in every process. After `fork` the child has its own copy of both ends. If the child keeps its copy of the write end, it waits forever for data that it could only send to itself.
- A pipe holds only a limited amount of data (64 KiB by default on Linux). When it is full, `write` blocks until the other side reads. That is fine here, because the child reads while the parent writes, but write the message in a loop: `write` may write fewer bytes than you asked for.
- In the child, use `_exit`, not `exit` or `return`. `exit` flushes `stdio` buffers copied from the parent, and returning would run the rest of the parent's code in the child.
- `WIFEXITED(status)` and `WEXITSTATUS(status)` decode a normal exit, `WIFSIGNALED(status)` and `WTERMSIG(status)` a death by signal.
- Writing to a pipe whose read ends are all closed sends the writer `SIGPIPE`, which kills it by default. If `SIGPIPE` is ignored, blocked or caught, `write` fails with `EPIPE` instead. The `EPIPE` test ignores `SIGPIPE`.
- Close the pipe ends on error paths too, and save `errno` before cleanup calls that might change it.

## Useful man pages

`man 2 pipe`, `man 7 pipe`, `man 2 fork`, `man 2 _exit`, `man 2 waitpid`, `man 2 write`
