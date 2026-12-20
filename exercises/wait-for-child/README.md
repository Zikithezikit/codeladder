# Wait for a Child

Write `wait_for_child` and `poll_child`: wait for one specific child process with `waitpid`, find out how it ended, and check on it without blocking.

## Instructions

```c
int wait_for_child(pid_t pid);
int poll_child(pid_t pid, int *result);
```

`wait_for_child`:

- Block until the child `pid` has ended, with `waitpid(pid, &status, 0)`.
- Return its exit code (`WEXITSTATUS`) if it exited normally (`WIFEXITED`). If a signal killed it (`WIFSIGNALED`), return `128 + WTERMSIG(status)`, the number the shell puts in `$?`.
- Wait for that child only, even if other children have already ended.
- If `waitpid` fails with `EINTR` (a signal arrived while you were waiting), call it again.
- On any other failure return `-1` with `errno` set by `waitpid`: `ECHILD` when `pid` is not your child or has already been waited for.

`poll_child`:

- Check whether the child has ended without blocking, with `waitpid(pid, &status, WNOHANG)`.
- If it has ended, store the same value `wait_for_child` would return in `*result` and return `1`. The child is now waited for.
- If it is still running, `waitpid` returns `0`: leave `*result` alone and return `0`.
- On failure return `-1` with `errno` set by `waitpid`.

## Things to know

- A child that has ended stays a *zombie*: its process ID and exit status are kept until the parent collects them with a wait call. Too many zombies and `fork` starts failing. The tests' harness reports any child you leave unreaped.
- `waitpid(-1, ...)` and `wait(...)` collect *any* child that has ended. To wait for one particular child, pass its pid.
- `status` is not the exit code. It packs several facts into one `int`; read it only with the macros: `WIFEXITED(status)` then `WEXITSTATUS(status)` (0-255), or `WIFSIGNALED(status)` then `WTERMSIG(status)`.
- An exit code is only 8 bits: `exit(256)` looks like `exit(0)` to the parent.
- With `WNOHANG`, `waitpid` returns `0` instead of blocking when the child is still running. Polling in a loop works but wastes CPU; use it to *check*, not to wait.
- Once a child has been waited for, its pid is no longer yours: waiting again fails with `ECHILD`, and the kernel may give the same pid to a new process later.

## Useful man pages

`man 2 waitpid`, `man 2 wait`, `man 7 signal`
