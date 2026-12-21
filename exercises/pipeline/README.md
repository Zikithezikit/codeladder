# Build a Pipeline

Write `run_pipeline`, which runs two commands connected by a pipe, exactly like the shell's `cmd1 | cmd2`. It is the heart of every shell, and the place where a single forgotten `close` makes a program hang forever.

## In this lesson

- What `cmd1 | cmd2` looks like in terms of file descriptors
- Plugging a pipe end into standard input or output with `dup2`, then running a program with `exec`
- Why the shell forks twice, and who must close which end of the pipe
- What the closes are for: end of file and `SIGPIPE`
- Waiting for both commands, and the exit status of a pipeline

## What the shell's `|` builds

When you type `ls | sort -r`, the shell starts both programs at the same time and connects them with a pipe: whatever `ls` writes to its standard output comes out of `sort`'s standard input.

```flow
[cmd1] --writes to fd 1--> {pipe} --reads from fd 0--> [cmd2]
[cmd1] --fd 2--> [terminal] <--fd 2-- [cmd2]
```

Neither program knows about the pipe: they use descriptors 1 and 0 as always, and the shell set them up before the programs started. Standard error is not part of the pipe; both commands share the shell's.

The pipe itself comes from the call you met in [Send a Message Through a Pipe](#/ex/pipe-message):

```call
r = pipe(fds)
r: `0`, or `-1` with `errno` set
fds: two ints for the kernel to fill: `fds[0]` reads, `fds[1]` writes
```

A pipe has no name, only these two descriptors. So only the process that called `pipe` and the children it forks afterwards can use it. That is why the shell creates the pipe first and forks second.

## Plugging a pipe end into fd 0 or fd 1

A child that will run `cmd1` must have the pipe's write end as its descriptor 1. `dup2`, from [Redirect Standard Output](#/ex/redirect-stdout), does exactly that:

```call
r = dup2(fds[1], STDOUT_FILENO)
r: the new descriptor (`1`), or `-1`
fds[1]: the pipe's write end, to be copied
STDOUT_FILENO: the number it gets; the old fd 1 is closed
```

```flow
[fd 1] --before--> [terminal]
[fd 1] --after `dup2()`--> {pipe's write end}
```

After `dup2`, the child has the write end twice (as fd 1 and as `fds[1]`), and the read end as well. It needs only fd 1, so it closes both originals, `fds[0]` and `fds[1]`. Then it calls `execvp`. Open descriptors survive `exec`, so the new program starts with the pipe already on its standard output.

The child for `cmd2` does the mirror image: `dup2(fds[0], STDIN_FILENO)`, close both originals, `execvp`.

## Two forks, three copies of every end

Why fork twice? The shell could fork once and `exec` `cmd2` itself, but then the shell would be gone, replaced by `cmd2`. It has to stay alive to wait for the commands and print the next prompt, so it forks one child per command.

```flow
{parent} --fork()--> [child 1: runs cmd1]
{parent} --fork()--> [child 2: runs cmd2]
```

Each `fork` copies the descriptor table. After the second fork, the read end and the write end are each open in three processes: the parent and both children. Only two of those six descriptors are useful: the write end in `cmd1` (as fd 1) and the read end in `cmd2` (as fd 0). Every other copy must be closed:

- Child 1 closes both originals after its `dup2`.
- Child 2 closes both originals after its `dup2`.
- The parent uses neither end. It closes both as soon as the second child is started.

## What the closes are for

The kernel tracks how many descriptors are open on each end of a pipe, in all processes together. Two rules depend on those counts.

**End of file.** `read` on a pipe returns `0` only when every write end is closed. `cmd2` learns that its input is over when `cmd1` exits and its fd 1 goes away. If the parent, or `cmd2` itself, still holds a write end, that moment never comes. A command like `sort`, which prints nothing until its input ends, then waits forever.

**`SIGPIPE`.** When every read end is closed, a `write` to the pipe has nobody to deliver to, and the kernel sends the writer `SIGPIPE`, which kills it by default. That is how `yes | head -n 2` ends: `yes` prints `y` lines forever, `head` exits after two, and `yes` dies at its next write.

```flow
[yes] --endless `y` lines--> {pipe} --> [head -n 2]
```

If any process still holds a read end, nobody gets `SIGPIPE`. The pipe fills up, `yes` blocks in `write`, and it never ends.

## Demo: two children, one pipe

This program builds the shape of a pipeline without running any commands. Two children are joined by one pipe: the first writes numbered lines, the second counts the bytes that arrive. The parent only starts them, closes its copies and waits. Give it a second argument and the reader quits without reading anything.

```c relay.c
/* relay.c: two children joined by one pipe. */
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

static void report(const char *who, pid_t pid) {
    int ws;
    waitpid(pid, &ws, 0);
    if (WIFSIGNALED(ws))
        printf("%s: signal %d\n", who, WTERMSIG(ws));
    else
        printf("%s: exit %d\n", who, WEXITSTATUS(ws));
}

int main(int argc, char *argv[]) {
    int fds[2], lines = argc > 1 ? atoi(argv[1]) : 3;
    int quit = argc > 2;        /* reader quits at once */
    if (pipe(fds) == -1) {
        perror("relay: pipe");
        return 1;
    }
    pid_t w = fork();
    if (w == 0) {               /* child 1: the writer */
        close(fds[0]);
        for (int i = 1; i <= lines; i++)
            dprintf(fds[1], "line %d\n", i);
        _exit(0);
    }
    pid_t r = fork();
    if (r == 0) {               /* child 2: the reader */
        close(fds[1]);
        char buf[4096];
        long n, total = 0;
        while (!quit && (n = read(fds[0], buf, 4096)) > 0)
            total += n;
        dprintf(1, "reader: got %ld bytes\n", total);
        _exit(0);
    }
    close(fds[0]);              /* parent: uses neither */
    close(fds[1]);
    report("reader", r);
    report("writer", w);
    return 0;
}
```

1. The pipe is created once, before both forks, so both children inherit both ends.
2. The writer closes the read end it does not use, writes its lines and ends with `_exit`, which also closes its write end. `dprintf` is `printf` to a file descriptor.
3. The reader closes the write end it does not use. Without that close, its own copy would keep `read` from ever returning `0`. It prints its total with `dprintf` as well, which writes at once: `_exit` would drop text still waiting in a `stdio` buffer.
4. The parent uses neither end, so it closes both right after the second `fork`. Once the children have closed theirs too, each end is open in exactly one process.
5. `report` waits for one child by its PID and prints how it ended. The parent waits for the reader first, no matter which child ends first: `waitpid` with a PID returns for that child only.

Compile it and run it three times:

```console
$ gcc -Wall -Wextra -o relay relay.c
$ ./relay
reader: got 21 bytes
reader: exit 0
writer: exit 0
$ ./relay 100000
reader: got 1088895 bytes
reader: exit 0
writer: exit 0
$ ./relay 100000 -q
reader: got 0 bytes
reader: exit 0
writer: signal 13
```

More than a megabyte went through a 64 KiB pipe, because the reader read while the writer wrote. In the last run the reader exited at once, closing the last read end, so the writer's next `write` raised `SIGPIPE` (signal 13) and killed it. Delete the parent's `close(fds[0])` and that run never ends: the writer fills the pipe and blocks, and the parent waits for it forever. Delete `close(fds[1])` instead and the first run hangs: the reader never sees end of file.

## Waiting for both, and the pipeline's status

In a pipeline both ends are children, and the parent only starts them and waits. Start both before you wait for either. A pipe holds 64 KiB by default: if you wait for `cmd1` before `cmd2` exists, and `cmd1` writes more than that, it blocks on the full pipe and you wait forever.

`wait` returns whichever child ends first, and that is not always `cmd2`: in `yes | head -n 2`, `head` finishes first. Wait for each child by its PID:

```call
w = waitpid(pid2, &status, 0)
w: `pid2` once it has ended, or `-1`
pid2: the child to wait for, and no other
&status: where the kernel stores how it ended
0: no options: block until it ends
```

The pipeline's result is what the shell puts in `$?`, and that is the status of the last command only. In the shell, `false | true` leaves `$?` at `0`, and `true | false` leaves it at `1`. Decode it as in [Run a Command](#/ex/run-command): the exit code, or `128` plus the signal number if a signal killed `cmd2`. The status of `cmd1` is thrown away, but `cmd1` still has to be waited for, or it stays behind as a zombie.

## Your turn

```c
int run_pipeline(char *const cmd1[], char *const cmd2[]);
```

1. Create one pipe.
2. Fork a child for `cmd1`. Make the pipe's write end its standard output with `dup2`, close both original pipe ends, and `execvp(cmd1[0], cmd1)`.
3. Fork a child for `cmd2`. Make the pipe's read end its standard input, close both original pipe ends, and `execvp(cmd2[0], cmd2)`.
4. In the parent, close both pipe ends, then wait for both children.

If `exec` fails, the child ends with `_exit(127)`. Do not redirect anything else: `cmd1` reads the inherited standard input, `cmd2` writes to the inherited standard output, and both share standard error.

Return what the shell would put in `$?` after the pipeline, which is about `cmd2`, the last command: its exit code, or `128` plus the signal number if a signal killed it. The status of `cmd1` is ignored, but `cmd1` must still be waited for. On failure return `-1`, with `errno` set by the call that failed:

- When no file descriptors are left, `pipe` fails with `EMFILE`, and no child must be started.
- When a `fork` fails (`EAGAIN`), close both pipe ends, and if `cmd1` was already started, wait for it before returning.

The tests run pipelines like `printf ... | tr a-z A-Z`, `printf ... | sort`, `cat big.txt | cat` and `yes | head -n 2`. They check the output and the returned status (also when `cmd1` ends after `cmd2`, and when a signal kills `cmd2`), a missing program (`127`, with nothing flushed twice), that each command holds only its own end of the pipe, that no pipe end or child is left behind, and the `EMFILE` and `EAGAIN` failures.

## Things to know

- Use `_exit`, not `exit`, in a child whose `exec` failed. The child is still a copy of your program, with copies of its unflushed `stdio` buffers, and `exit` would write them a second time.
- Wait for every child you started, also on error paths. When the second `fork` fails, close both pipe ends before you wait for `cmd1`: with no read end left anywhere, its next write gets `SIGPIPE` instead of blocking on a full pipe.
- Cleanup calls like `close` and `waitpid` can change `errno`. Save it right after the call that failed, and put it back before you return `-1`.
- A missing `cmd1` is not an error for the pipeline: its child exits with `127`, `cmd2` sees end of file at once, and the result is `cmd2`'s status.
- `waitpid` can fail with `EINTR` if a signal handler runs while it waits. Call it again in that case.

## Summary

- `cmd1 | cmd2` is one pipe, with its write end on `cmd1`'s fd 1 and its read end on `cmd2`'s fd 0. The commands never know.
- Each child uses `dup2` to put its end in place, closes both original descriptors, and calls `execvp`. Descriptors survive `exec`.
- The shell forks once per command and stays in control. After the forks, every end exists in three processes, and every unused copy must be closed.
- `read` sees end of file only when all write ends are closed. A writer gets `SIGPIPE` only when all read ends are closed.
- Start both commands, then `waitpid` each one by PID. The pipeline's status is the last command's.

Next, [Talk Through a Named Pipe](#/ex/named-pipe) gives a pipe a name in the file system, so two unrelated programs can find it.

## Useful man pages

`man 2 pipe`, `man 7 pipe`, `man 2 dup2`, `man 3 execvp`, `man 2 waitpid`, `man 7 signal`
