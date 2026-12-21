# Fork Basics

Create your first processes with `fork`: one call, two processes, and two different return values that tell each process which one it is.

## Instructions

```c
pid_t spawn_child(int exit_code);
pid_t fork_and_report(const char *path);
```

`spawn_child`:

- Call `fork`. In the child, end at once with `_exit(exit_code)`.
- In the parent, return the child's process ID (what `fork` returned). Do not wait: the caller waits.
- If `fork` fails, return `-1`.

`fork_and_report`:

- Call `fork`. The child creates or truncates the file at `path` (mode `0644`), writes exactly one line and ends with `_exit(0)` (or `_exit(1)` if it could not create or write the file):
  ```
  child pid=<getpid()> ppid=<getppid()>
  ```
- The parent waits for that child with `waitpid(pid, NULL, 0)`, then opens the same file with `O_WRONLY | O_APPEND` (no `O_CREAT`), adds this line and closes the file:
  ```
  parent pid=<getpid()> child=<the child's pid>
  ```
- Return the child's pid. Return `-1` with `errno` set if `fork`, `waitpid`, or the parent's `open` or `write` fails. When the child could not create the file, the parent's `open` fails with `ENOENT`, which is what the tests expect. Even then, wait for the child before returning.
- Use `snprintf` to build each line, then `write` it.

## Things to know

- `fork` creates a copy of the calling process. Both processes continue from the same point: in the parent, `fork` returns the child's pid (always greater than 0); in the child, it returns `0`; on failure, the parent gets `-1` and there is no child.
- The child gets a copy of the parent's memory, open file descriptors and stdio buffers. Changes after the fork are private to each process.
- The child must never return from your function: it would continue running the caller's code as a second copy. End it explicitly.
- Use `_exit`, not `exit`, to end a forked child. `exit` flushes stdio buffers, and the child's buffers are copies of the parent's: anything the parent had buffered but not yet written would be written twice. The tests check this.
- `getpid` returns the calling process's ID and `getppid` its parent's. In the child, `getppid()` is the pid of the process that called `fork`.
- A child that has ended stays in the process table as a *zombie* until its parent waits for it. `waitpid(pid, NULL, 0)` blocks until that child ends and then removes it. The next exercise looks at waiting in detail.

## Useful man pages

`man 2 fork`, `man 2 getpid`, `man 2 getppid`, `man 2 _exit`, `man 2 waitpid`
