# Capture a Command's Output

Write `capture_output`, which runs a command and collects what it prints, the way the shell's `$(command)` does. It combines everything so far: a pipe, `fork`, `dup2` and `exec`.

## In this lesson

- Pointing a child's standard output into a pipe with `dup2`
- Starting the command with `execvp`, and ending the child when that fails
- Closing every extra pipe end, so that end of file can arrive
- Reading everything before you wait, and why the order matters
- Turning a wait status into the shell's `$?`

## Redirecting output into a pipe

When you type `today=$(date)`, the shell needs the text that `date` prints. `date` knows nothing about this. It writes to descriptor 1, as always. The trick is to make descriptor 1 lead into a pipe before `date` starts, and to read the other end of that pipe yourself.

```flow
[command] --fd 1--> [pipe] --read()--> [your program]
[command] --fd 2--> [terminal]
```

You already know how to make the pipe and the child from [Send a Message Through a Pipe](#/ex/pipe-message). The new step happens in the child, after `fork` and before `exec`:

```call
fd = dup2(fds[1], STDOUT_FILENO)
fd: `1` on success, `-1` on error
fds[1]: the pipe's write end, the descriptor to copy
STDOUT_FILENO: the slot to fill; whatever was open there is closed first
```

After `dup2`, descriptor 1 and `fds[1]` are two names for the same pipe end. Open descriptors survive `exec`, so the new program inherits descriptor 1 as it is, and everything it prints goes into the pipe.

Only descriptor 1 changes. Standard input and standard error stay where they were, so the command's error messages still go wherever your own standard error goes. The shell's `$(...)` behaves the same way: it captures output, not complaints.

## Starting the command

```call
execvp(argv[0], argv)
execvp: returns only when it fails: `-1`, with `errno` set
argv[0]: the program; a name without `/` is searched in `PATH`
argv: all the arguments, `argv[0]` first, ending with `NULL`
```

`execvp` replaces the child's program with the command. The `p` means it looks the name up in the directories of `PATH`, like the shell, so `"echo"` finds the real `echo` wherever it lives. The `v` means the arguments come as an array, which is exactly what `capture_output` receives.

A successful `exec` never returns. So any line after it runs only when the command could not be started, for example when no such program exists. Then the child must end right there with `_exit(127)`. `127` is the code the shell uses for "command not found".

Use `_exit`, not `exit`. The child is still a copy of your program, including any `stdio` output that was buffered and not yet written. `exit` would flush those buffers a second time, and the text would appear twice. `_exit` ends the process without touching them.

## Closing every extra end

After `fork`, both processes hold both ends of the pipe. After `dup2`, the child holds the write end twice. When the cleanup is done, exactly two descriptors should be left for the pipe:

```flow
[child: fd 1] --write end--> {pipe} --read end--> [parent: read end]
```

- The child closes `fds[0]` and `fds[1]` after `dup2`. The command should hold one descriptor for the pipe, its standard output, and nothing else. A stray copy is passed on to the command and to every process it starts.
- The parent closes `fds[1]` right after `fork`. `read` on a pipe returns `0` only when no process anywhere holds a write end. If the parent keeps its own copy, end of file never comes: it waits for data that only it could send.
- The parent closes `fds[0]` once it has read everything.

## Demo: feeding a list to a command

The same pattern works in the other direction. This program runs any command with its standard input connected to a pipe, writes a short list into the pipe, and reports how the command exited. It is a small `printf '...' | command`.

```c feed.c
/* feed.c: send a list to a command's standard input. */
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    const char *list = "pear\napple\nfig\n";
    int fds[2], ws;

    if (argc < 2) {
        fprintf(stderr, "usage: feed command [arg...]\n");
        return 2;
    }
    if (pipe(fds) == -1) {
        perror("feed: pipe");
        return 1;
    }
    pid_t pid = fork();
    if (pid == -1) {
        perror("feed: fork");
        return 1;
    }
    if (pid == 0) {
        dup2(fds[0], STDIN_FILENO);
        close(fds[0]);
        close(fds[1]);
        execvp(argv[1], &argv[1]);
        perror("feed: exec");
        _exit(127);
    }
    close(fds[0]);
    if (write(fds[1], list, strlen(list)) == -1)
        perror("feed: write");
    close(fds[1]);
    waitpid(pid, &ws, 0);
    if (WIFEXITED(ws))
        printf("feed: %s exited with %d\n", argv[1],
               WEXITSTATUS(ws));
    return 0;
}
```

1. `dup2(fds[0], STDIN_FILENO)` makes the pipe's read end the child's descriptor 0. It is the mirror image of what `capture_output` does with descriptor 1.
2. The child then closes both original ends. The command reads descriptor 0 and knows nothing about `fds`.
3. `execvp(argv[1], &argv[1])` runs the rest of the demo's own command line. `argv[1]` is the program, and `&argv[1]` is an array that starts there and ends with the `NULL` that `main` always gets.
4. `perror` and `_exit(127)` run only if the `exec` failed.
5. The parent closes the read end it does not use, writes the list, and closes the write end. That last `close` is the end of file for the command. `sort` cannot print anything before it has seen all its input: without the `close`, `sort` waits in `read` and the parent waits in `waitpid`, forever.
6. `waitpid` collects the child, and `WEXITSTATUS` takes the exit code out of the status.

Compile it and feed a few commands, including one that does not exist:

```console
$ gcc -Wall -Wextra -o feed feed.c
$ ./feed sort
apple
fig
pear
feed: sort exited with 0
$ ./feed tr a-z A-Z
PEAR
APPLE
FIG
feed: tr exited with 0
$ ./feed sh -c 'read first; echo "got $first"; exit 4'
got pear
feed: sh exited with 4
$ ./feed no-such-command
feed: exec: No such file or directory
feed: no-such-command exited with 127
```

The commands print straight to the terminal, because only their standard input was redirected. The `feed:` line always comes last, since the parent prints it after `waitpid` returns. In the last run, `execvp` failed, so the child reported the error and ended with `127`. Once in a while that run prints only the error line: if the child exits before the parent's `write`, no read end is left, and `SIGPIPE` kills `feed` silently, as in [Send a Message Through a Pipe](#/ex/pipe-message).

## Read first, wait second

In `capture_output` the data flows from the child to the parent, and the parent has to keep up. A pipe holds a limited amount, 64 KiB by default on Linux. When it is full, the command's `write` blocks until someone reads. So the parent's work has a fixed order:

```flow
[read until 0] --> [close the read end] --> [waitpid]
```

Call `waitpid` first and small outputs still work, but large ones hang: the command waits for you to read, and you wait for it to exit. The same deadlock happens if you stop reading when `buf` is full. So keep reading until `read` returns `0`:

```call
n = read(fds[0], p, room)
n: bytes that arrived; `0` once every write end is closed
fds[0]: the pipe's read end
p: where the bytes go: the next free byte of `buf`, or a scratch buffer
room: how many bytes fit at `p`
```

A pipe gives you whatever has arrived so far, so `n` can be anything from 1 to `room`. Once `buf` is full, read the rest into a scratch buffer and throw it away. Count every byte either way.

When `waitpid` returns, the status says how the command ended. The shell turns it into `$?`: the exit code if the command exited, or `128` plus the signal number if a signal killed it. A command killed by `SIGTERM` (signal 15) gives `143`.

## Your turn

```c
ssize_t capture_output(char *const argv[], char *buf, size_t size, int *status);
```

1. Create a pipe and `fork`.
2. In the child: make the pipe's write end the standard output with `dup2`, close both original pipe ends, and run the program with `execvp(argv[0], argv)`, which searches `PATH` like the shell. If `exec` fails, end the child with `_exit(127)`. Leave standard input and standard error alone.
3. In the parent: close the write end, then `read` from the read end until `read` returns `0`. Store the first `size` bytes in `buf` (do not add a `'\0'`). Keep reading after `buf` is full, and throw those bytes away.
4. Close the read end and wait for the child. If `status` is not `NULL`, store there what the shell would put in `$?`: the exit code if the command exited, or `128` plus the signal number if a signal killed it.

Return the total number of bytes the command wrote, even when that is more than `size`. On failure return `-1`, with `errno` set by the call that failed:

- `EMFILE` from `pipe` when no file descriptors are left. Then no child must be started.
- `EAGAIN` from `fork`. Then close both pipe ends before returning.
- On any failure after the pipe was created, both pipe ends are closed, and a child that was started is still waited for.

The tests run `echo`, `printf`, `cat` and `sh -c`. They check the exit status and death by signal, a missing program (`127`, and nothing flushed twice), output much larger than the pipe buffer with both a big and a tiny `buf`, that standard error is left alone, that the command holds no descriptor for the pipe besides its standard output, that no pipe end or child is left behind, and both failures above.

## Things to know

- Decode the wait status with `WIFEXITED`/`WEXITSTATUS` and `WIFSIGNALED`/`WTERMSIG`, as in [Run a Command](#/ex/run-command).
- Save `errno` before cleanup calls such as `close` on an error path, and restore it before returning: `close` may change it.
- Some programs check whether their standard output is a terminal and behave differently in a pipe. `ls`, for example, prints one name per line. `stdio` also buffers fully when descriptor 1 is a pipe, so a command's output may arrive in one large piece instead of line by line.
- If a signal handler interrupts `read` or `waitpid`, the call can fail with `EINTR`. Call it again; it is not a real error.

## Summary

- `dup2(fds[1], STDOUT_FILENO)` in the child, before `exec`, sends everything the command prints into the pipe. Standard input and standard error stay as they were.
- `execvp` searches `PATH` and returns only on failure. The child then ends with `_exit(127)`, so no `stdio` buffer is flushed twice.
- Close every extra pipe end: both originals in the child, the write end in the parent. `read` returns `0` only when no write end is left open.
- Read until end of file, then wait. Stopping early or waiting first deadlocks as soon as the output outgrows the pipe.
- The shell's `$?` is the exit code, or `128` plus the signal number for a command killed by a signal.

Next, [Build a Pipeline](#/ex/pipeline) connects two commands to each other, the way the shell runs `a | b`.

## Useful man pages

`man 2 pipe`, `man 2 dup2`, `man 3 execvp`, `man 2 read`, `man 2 waitpid`, `man 7 pipe`
