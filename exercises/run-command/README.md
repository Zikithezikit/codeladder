# Run a Command

Write `run_command`, the heart of every shell: `fork` a child, replace it with another program using `execvp`, and wait for it to finish.

## Instructions

```c
int run_command(char *const argv[]);
```

- `argv` is a `NULL`-terminated argument vector, for example `{"sh", "-c", "exit 42", NULL}`. `argv[0]` is the program to run.
- `fork` a child. In the child, call `execvp(argv[0], argv)`. `execvp` searches `$PATH` for the program unless `argv[0]` contains a `/`.
- If `execvp` returns, it failed (program not found, not executable...). End the child with `_exit(127)`, the code shells use for "command not found".
- In the parent, wait for the child with `waitpid`. If `waitpid` fails with `EINTR`, call it again.
- Return what the shell would put in `$?`: the exit code if the program exited, or `128 + the signal number` if a signal killed it.
- Return `-1` with `errno` set if `fork` or `waitpid` fails. The tests make `fork` fail with `EAGAIN` by lowering the limit on the number of processes (`ulimit -u`).

## Things to know

- `exec` does not create a process: it replaces the program running in the current one. The process ID, open file descriptors (except those marked close-on-exec) and current directory stay; the code, data and stack are replaced. That is why the shell forks first.
- A successful `exec` never returns. Any code after it runs only when it failed, so you do not even need to check its return value.
- After a failed `exec` the child is still a copy of your program. End it with `_exit`, never `exit` and never `return`: `exit` would flush the stdio buffers it shares with the parent a second time, and returning would make two processes run the caller's code. The tests check both.
- The `p` in `execvp` means "search `$PATH`" and the `v` means "arguments as a vector". `argv[0]` is passed to the program too: by convention it is the program's name.
- No shell is involved: arguments go to the program exactly as they are, spaces included. To use shell features like `>` or `$1`, run `sh -c "..."`.
- Real shells go one step further: they exit with `126` when the program exists but cannot be executed (`errno` is `EACCES`). Here every failed `exec` gives `127`.

## Useful man pages

`man 3 execvp`, `man 2 execve`, `man 2 fork`, `man 2 waitpid`, `man 2 _exit`
