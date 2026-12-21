# Decode a Wait Status

Write `decode_status`: take the `int` that `waitpid` stores and say what really happened to the child. Did it exit (with which code), die from a signal (leaving a core dump or not), stop, or continue?

## Instructions

```c
enum child_state { CHILD_EXITED, CHILD_KILLED, CHILD_STOPPED, CHILD_CONTINUED };

struct child_status {
    enum child_state state;
    int exit_code;   /* CHILD_EXITED only, otherwise 0 */
    int signal;      /* CHILD_KILLED or CHILD_STOPPED only, otherwise 0 */
    int core_dumped; /* CHILD_KILLED only: 1 or 0, otherwise 0 */
};

int decode_status(int status, struct child_status *out);
```

- Fill `*out` using only the `W*` macros from `<sys/wait.h>`:
  - `WIFEXITED(status)`: the child exited. `exit_code` is `WEXITSTATUS(status)`.
  - `WIFSIGNALED(status)`: a signal killed it. `signal` is `WTERMSIG(status)`, and `core_dumped` is `1` if `WCOREDUMP(status)` is true, else `0`.
  - `WIFSTOPPED(status)`: a signal stopped it. `signal` is `WSTOPSIG(status)`.
  - `WIFCONTINUED(status)`: `SIGCONT` resumed it.
- Set every field that does not apply to `0`.
- Return `0`. If `status` matches none of the four macros, return `-1` with `errno` set to `EINVAL` and leave `*out` unchanged.
- The tests make real children exit, kill themselves, call `abort()`, and stop and continue, then pass you the statuses `waitpid` reported. A few statuses are built by hand in the Linux layout instead: a stop by `SIGTSTP`, and the ones for core dumps, because whether a real core dump is written depends on the machine's settings.

## Things to know

- A wait status is not an exit code. On Linux the exit code sits in bits 8-15, the signal number in bits 0-6 and the core-dump flag in bit 7, but that layout is an implementation detail: always use the macros.
- Check `WIFEXITED` or `WIFSIGNALED` before using `WEXITSTATUS` or `WTERMSIG`. On a killed child, `WEXITSTATUS` still returns a number (usually `0`), and it means nothing.
- `exit(137)` and being killed by `SIGKILL` (9) look the same in the shell (`$?` is 137 in both cases, 128 + 9), but not in the status: one is `WIFEXITED`, the other `WIFSIGNALED`.
- Only the low 8 bits of an exit code reach the parent: `exit(300)` is seen as 44.
- `abort()` raises `SIGABRT`. Signals like `SIGABRT`, `SIGSEGV` and `SIGQUIT` ask the kernel for a *core dump*, a file with the process's memory for a debugger. Whether one is written depends on `ulimit -c` and system settings, and `WCOREDUMP` tells you whether it happened.
- `waitpid` only reports stopped children when you pass `WUNTRACED`, and continued ones when you pass `WCONTINUED`. A plain `waitpid(pid, &status, 0)` only returns when the child has ended.

## Useful man pages

`man 2 waitpid`, `man 7 signal`, `man 3 abort`, `man 5 core`
