# Count Signals

Write a signal handler that counts how many times `SIGUSR1` and `SIGUSR2` arrive. A handler interrupts your program at any instruction, so even this tiny job has rules: how you install it, what it may touch, and what it may call.

## Instructions

```c
int start_counting(void);
int signal_count(int sig);
int stop_counting(void);
```

`start_counting` installs one handler for both `SIGUSR1` and `SIGUSR2` with `sigaction`:

- The handler adds one to the counter of the signal it received (its `int` argument says which) and does nothing else.
- Keep the counters in `static volatile sig_atomic_t` variables. Set both to `0` in `start_counting`.
- Set `sa_flags` to `SA_RESTART`, and start from an empty `sa_mask` (`sigemptyset`).
- Save the dispositions the two signals had before (the third argument of `sigaction`).
- Return `0`, or `-1` with `errno` set by `sigaction`. If the second `sigaction` fails, put the first signal back the way it was.

`signal_count(sig)` returns the count for `SIGUSR1` or `SIGUSR2`. For any other signal it returns `-1` and sets `errno` to `EINVAL`.

`stop_counting` gives both signals back their saved dispositions. The counts keep their values. Return `0`, or `-1` with `errno` set by `sigaction`.

The tests send signals with `raise`, from a child process with `kill`, and while the signal is blocked. They check that a `read` interrupted by a counted signal goes on, and that a signal that was ignored before is ignored again after `stop_counting`.

## Things to know

- A handler can run between any two instructions of your program, even in the middle of `printf` or `malloc`. So it may only call **async-signal-safe** functions (`write` and `_exit` are, `printf` and `malloc` are not; see `man 7 signal-safety`). The safest handler just sets or changes a variable.
- That variable must be `volatile sig_atomic_t`. `volatile` stops the compiler from keeping its value in a register, where the rest of the program would never see the handler's change. `sig_atomic_t` is an integer type a signal cannot interrupt halfway through a read or a write.
- Standard signals **do not queue**. A pending signal is a single bit: sending it again before it is delivered changes nothing. Count deliveries, never assume every `kill` arrives on its own. While a handler runs, the kernel blocks its signal, so the handler is not interrupted by itself.
- Without `SA_RESTART`, a signal that arrives while the program is blocked in `read`, `write` or `waitpid` makes that call fail with `EINTR`. With it, the kernel restarts the call for you. Some calls, like `poll` and `nanosleep`, are never restarted.
- Prefer `sigaction` to `signal`: what `signal` does differs between systems (some reset the handler after one delivery), and it cannot set flags or tell you the old disposition.
- A signal a process sends itself with `raise` or `kill` is delivered before that call returns, unless it is blocked. Blocked signals wait, pending, until `sigprocmask` unblocks them.

## Useful man pages

`man 2 sigaction`, `man 7 signal`, `man 7 signal-safety`, `man 2 sigprocmask`, `man 2 kill`, `man 3 raise`
