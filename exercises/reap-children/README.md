# Reap Children

Write `run_children`: start several worker processes at once, then collect every one of them as it finishes, so that none is left behind as a zombie.

## Instructions

```c
int run_children(int n, int (*work)(int index), int codes[]);
```

- Start `n` children with `fork`, one after the other, without waiting in between. Child `i` ends with `_exit(work(i))`: it calls `work(i)` once and uses the return value as its exit code. Use `_exit`, not `exit`: the children must not flush the copies of the parent's stdio buffers they inherited.
- Remember each child's pid: child `i`'s result belongs in `codes[i]`.
- Once all are started, wait for them with `waitpid(-1, &status, 0)`, which returns whichever child ends next. Find its index by its pid and store in `codes[index]`:
  - its exit code if it exited;
  - `128 + the signal number` if a signal killed it.
- Keep going until every child you started has been waited for. Retry `waitpid` when it fails with `EINTR`.
- Return `0`, also when `n` is `0` (then start nothing).
- If a `fork` fails, start no more children, still wait for the ones already running (and store their results), and return `-1` with `errno` set by that `fork`.
- The tests check that all children run at the same time, that a child that ends early is collected while another one is still running, and that a `waitpid` interrupted by a signal is retried.

## Things to know

- Waiting for the children in the order you started them collects every exit code too, but a child that ends early stays a zombie until all the children before it have ended. With long-running workers that can be a long time; `waitpid(-1, ...)` collects each one as it ends.
- `waitpid(-1, ...)` collects *any* child of the process, including ones you did not start. Code that uses it should own all of its process's children; that is why this function assumes the caller has none.
- `waitpid(-1, ...)` fails with `ECHILD` when there are no children left at all. Counting the children still running tells you when to stop without relying on that.
- `fork` fails with `EAGAIN` when you hit the limit on the number of processes per user (`ulimit -u`). Even then, the children already running must be waited for, or they become zombies.
- `int (*work)(int index)` is a pointer to a function: call it like a function, `work(i)`. The child calls it; the parent never does.
- Keep the pids in an array of `n` `pid_t` that you `malloc` (if `malloc` fails, return `-1`: it has set `errno` to `ENOMEM`), and free it before returning.

## Useful man pages

`man 2 fork`, `man 2 waitpid`, `man 2 _exit`, `man 2 getrlimit`
