# Build a Pipeline

Write `run_pipeline`, which runs two commands connected by a pipe, exactly like the shell's `cmd1 | cmd2`. It is the heart of every shell, and the place where a single forgotten `close` makes a program hang forever.

## Instructions

```c
int run_pipeline(char *const cmd1[], char *const cmd2[]);
```

1. Create one pipe.
2. Fork a child for `cmd1`. Make the pipe's write end its standard output with `dup2`, close both original pipe ends, and `execvp(cmd1[0], cmd1)`.
3. Fork a child for `cmd2`. Make the pipe's read end its standard input, close both original pipe ends, and `execvp(cmd2[0], cmd2)`.
4. In the parent, close both pipe ends, then wait for both children.

If `exec` fails, the child ends with `_exit(127)`. Do not redirect anything else: `cmd1` reads the inherited standard input, `cmd2` writes to the inherited standard output, and both share standard error.

Return what the shell would put in `$?` after the pipeline, which is about `cmd2`, the last command: its exit code, or `128` plus the signal number if a signal killed it, as in `run-command`. The status of `cmd1` is ignored, but `cmd1` must still be waited for. On failure return `-1`, with `errno` set by the call that failed:

- When no file descriptors are left, `pipe` fails with `EMFILE`, and no child must be started.
- When a `fork` fails (`EAGAIN`), close both pipe ends, and if `cmd1` was already started, wait for it before returning.

The tests run pipelines like `printf ... | tr a-z A-Z`, `printf ... | sort`, `cat big.txt | cat` and `yes | head -n 2`. They check the output and the returned status (also when `cmd1` ends after `cmd2`, and when a signal kills `cmd2`), a missing program (`127`, with nothing flushed twice), that each command holds only its own end of the pipe, that no pipe end or child is left behind, and the `EMFILE` and `EAGAIN` failures.

## Things to know

- After two `fork`s there are three copies of each pipe end: in the parent and in both children. Every copy that is not used must be closed.
- `cmd2` sees end of file only when **every** write end is closed. If the parent or `cmd2` itself keeps one, a command like `sort`, which waits for the end of its input, never finishes.
- When the reader is gone (all read ends closed), a `write` to the pipe kills the writer with `SIGPIPE`. That is how `yes | head -n 2` stops: `head` exits, and `yes` dies at its next write. If your process still holds the read end, `yes` runs forever.
- Start both commands before you wait for either. A pipe holds only 64 KiB by default: waiting for `cmd1` first deadlocks as soon as it writes more than that.
- `wait` returns whichever child ends first, and that is not always `cmd2`. Use `waitpid` with each child's pid, so you know which status belongs to `cmd2`.
- Use `_exit` in a child whose `exec` failed, and wait for every child you started, also on error paths.

## Useful man pages

`man 2 pipe`, `man 7 pipe`, `man 2 dup2`, `man 3 execvp`, `man 2 waitpid`, `man 7 signal`
