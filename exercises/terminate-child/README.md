# Terminate a Child

Write `terminate_child`, which stops a child process the polite way first and the hard way if it has to. Service managers, shells and test runners all do this: ask with `SIGTERM`, wait a little, then use `SIGKILL`.

## Instructions

```c
int terminate_child(pid_t pid, int grace_ms, int *status);
```

1. If `pid` is not positive, fail with `EINVAL` (see below why).
2. Call `waitpid(pid, &st, WNOHANG)` before sending anything. If it fails (`ECHILD`: not your child, or already waited for), return `-1` without sending a signal. If it returns `pid`, the child had already ended: you just reaped it, and you are done.
3. Send `SIGTERM` with `kill`.
4. Wait up to `grace_ms` milliseconds for the child to end. Check with `waitpid(..., WNOHANG)`, sleep a few milliseconds with `nanosleep`, and repeat until the child is reaped or the time is over. Return as soon as the child is gone.
5. If it is still running, send `SIGKILL` and wait for it with a blocking `waitpid`.

Always wait for `pid` itself, never for `-1` (any child): the caller's other children are not yours to reap. If `status` is not `NULL`, store the child's wait status in `*status`. Return `0` if the child ended without `SIGKILL`, `1` if you had to send `SIGKILL`, and `-1` with `errno` set on failure. Retry `waitpid` when it fails with `EINTR`.

The tests use children that die of `SIGTERM`, that catch it and take 200 ms to clean up and exit, that ignore it, and that have already exited. They check the return value, the status, how long the call took (loosely), that no child is left behind, that another child is left alone, and the errors for a pid that is not a child, for pid `0` and for a negative pid.

## Things to know

- `SIGTERM` is a request: the process can catch it to clean up (remove temporary files, finish writing), or even ignore it. `SIGKILL` (and `SIGSTOP`) cannot be caught, blocked or ignored. Always try `SIGTERM` first, so the program gets its chance to clean up.
- A pid is only a number. Once a child has been reaped, the kernel can give the same number to a new, unrelated process. A pid is safe to signal only while it belongs to your child that you have not waited for yet. That is why you check with `waitpid(..., WNOHANG)` first.
- `kill(0, sig)` signals your whole process group, `kill(-pgid, sig)` every process in group `pgid`, and `kill(-1, sig)` every process you are allowed to signal. A `pid` of `0` or below that reaches `kill` by mistake can end your whole session.
- `waitpid` with `WNOHANG` returns `0` while the child is still running, the pid once it has ended (and reaps it), and `-1` on error. Sending a signal to a child that has ended but was not reaped (a zombie) succeeds and does nothing.
- Measure the grace period with `clock_gettime(CLOCK_MONOTONIC, ...)`. Sleeping `grace_ms` in one go would make every call take the whole grace period, even when the child ends at once.
- Another way to wait with a timeout is to block `SIGCHLD` and use `sigtimedwait`. Polling every few milliseconds is simpler, and good enough here.

## Useful man pages

`man 2 kill`, `man 2 waitpid`, `man 7 signal`, `man 2 nanosleep`, `man 2 clock_gettime`
