# Send a Message Through a Pipe

Write `send_to_child`, which starts a child process and sends it a message through a pipe. Pipes are how the shell connects commands, and the rules you meet here (who closes which end, and when end of file happens) apply to every one of them.

## In this lesson

- Why two processes need the kernel's help to share data
- What a pipe is: a one-way byte buffer inside the kernel, with two descriptors
- Sharing a pipe with a child through `fork`, and closing the ends you do not use
- When the reader sees end of file, and what happens to a writer nobody reads
- A demo where a child reports back to its parent

## Processes that need to talk

After `fork`, the parent and the child each have their own copy of memory. If the child changes a variable, the parent never sees it, and an exit status from `0` to `255` is not much of a conversation.

To move real data, both processes have to go through something the kernel keeps outside either of them:

```flow
[process A] --write()--> {the kernel} --read()--> [process B]
```

This unit covers three such channels. A **pipe** connects related processes, a **named pipe** (FIFO) has a name in the file system that unrelated processes can open, and a **shared mapping** is memory that two processes can both see. Pipes come first: they are the simplest, and you already use them every time you type `|` in the shell.

## A pipe: a buffer with two ends

```call
r = pipe(fds)
r: `0` on success, `-1` with `errno` set
fds: an `int fds[2]` that `pipe` fills in
```

`pipe` creates a buffer inside the kernel and gives you two new file descriptors for it. `fds[1]` is the **write end** and `fds[0]` is the **read end**. One way to remember the order: `0` is for reading, like standard input, and `1` is for writing, like standard output.

```flow
[writer] --write(fds[1], ...)--> {pipe buffer} --read(fds[0], ...)--> [reader]
```

The data only goes one way. Bytes come out in the order they went in, and the pipe keeps no message boundaries: three `write` calls of 5 bytes each may come out as one `read` of 15. If you need two-way traffic, you make two pipes.

The buffer has a fixed size, 64 KiB by default on Linux. That size keeps the two sides loosely in step:

- `read` on an empty pipe waits until some data arrives.
- `write` on a full pipe waits until the reader takes some out.

So a fast writer cannot run far ahead of a slow reader.

## Sharing a pipe with fork

A pipe has no name, so another process cannot open it. To reach it, a process inherits its descriptors. That is why you call `pipe` first and `fork` second: the child gets copies of both descriptors, and both copies refer to the same pipe.

```flow
[parent: both ends] --fork()--> [child: copies of both ends]
```

Right after `fork`, four descriptors point at the pipe. Each process now picks a direction and closes the end it will not use. For a message from parent to child:

```flow
[parent] --writes fds[1]--> {pipe} --reads fds[0]--> [child]
```

The parent closes `fds[0]` and the child closes `fds[1]`. This is not just tidiness: a forgotten end can make a program hang forever.

## End of file, and writing to nobody

`read` on a pipe returns `0`, end of file, only when the pipe is empty **and every write end is closed**, in every process. While one write end is open anywhere, someone might still write, so `read` waits.

So the writer's `close` is how the reader learns that the message is complete. Data written before the `close` is not lost: the reader gets all of it, and only then sees `0`.

This explains the most common pipe bug. If the reader forgets to close its own copy of the write end, it waits for data that only it could send, forever.

The other direction has a rule too. A `write` to a pipe whose read ends are all closed cannot succeed, because nobody will read the data. The kernel sends the writer the signal `SIGPIPE`, which kills it by default. If the program ignores, blocks or catches `SIGPIPE`, the `write` fails with `EPIPE` instead.

## Demo: a child reports to its parent

This program turns the message around: the child is the writer and sends its command-line arguments to the parent, one per line. The parent prints what arrives and counts the bytes. With `-k`, the parent "forgets" to close its write end, so you can watch the hang happen.

```c tell.c
/* tell.c: a child sends its arguments to the parent. */
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    int keep = argc > 1 && strcmp(argv[1], "-k") == 0;
    int fd[2];

    if (pipe(fd) == -1) {
        perror("tell: pipe");
        return 1;
    }
    pid_t pid = fork();
    if (pid == -1) {
        perror("tell: fork");
        return 1;
    }
    if (pid == 0) {                 /* child: the writer */
        close(fd[0]);
        for (int i = 1 + keep; i < argc; i++) {
            if (write(fd[1], argv[i], strlen(argv[i])) == -1
                || write(fd[1], "\n", 1) == -1)
                _exit(1);
        }
        _exit(0);
    }
    if (!keep)                      /* parent: the reader */
        close(fd[1]);
    char buf[4096];
    ssize_t n, total = 0;
    while ((n = read(fd[0], buf, sizeof buf)) > 0) {
        if (write(1, buf, n) != n)
            return 1;
        total += n;
    }
    close(fd[0]);
    waitpid(pid, NULL, 0);
    printf("tell: %zd bytes, then end of file\n", total);
    return 0;
}
```

1. `pipe(fd)` comes before `fork`, so the child inherits both ends. After `fork`, it would make two unconnected pipes.
2. The child is the writer, so it closes `fd[0]` at once. It writes each argument and a newline, then ends with `_exit`. Ending the process also closes `fd[1]`.
3. The parent is the reader, so it closes `fd[1]`. With `-k` it skips that step, and the program has a bug on purpose.
4. The read loop is the one you use for files: go on while `read` returns more than `0`, however the bytes are split into chunks.
5. After end of file, the parent closes its read end and reaps the child with `waitpid`, as in the previous unit.

Compile it and try it. The last run uses `timeout` to stop the program after two seconds:

```console
$ gcc -Wall -Wextra -o tell tell.c
$ ./tell pipes carry bytes
pipes
carry
bytes
tell: 18 bytes, then end of file
$ ./tell
tell: 0 bytes, then end of file
$ timeout 2 ./tell -k never finished
never
finished
Terminated
$ echo $?
143
```

Eighteen bytes is three words plus three newlines. With no arguments the parent's first `read` returns `0`: an empty message is just end of file. With `-k` every word arrives and the child exits, yet the parent never prints its last line. Its own write end keeps it stuck in `read` until `timeout` kills it with `SIGTERM`: the shell prints `Terminated`, and the status is `143`, which is `128 + 15`. (This `timeout` passes that status on; GNU `timeout` prints nothing and reports `124` instead unless you add `--preserve-status`.)

## Your turn

```c
int send_to_child(const char *msg, size_t len, int (*reader)(int fd));
```

1. Create a pipe with `pipe(fds)`. `fds[0]` is the read end, `fds[1]` the write end.
2. `fork()` a child.
3. In the child: close the write end, call `reader(fds[0])`, and end the child with `_exit()`, using `reader`'s return value as the exit status. The child must never return from `send_to_child`.
4. In the parent: close the read end, write all `len` bytes of `msg` into the pipe, then close the write end. Closing it is how the child learns that the message is complete.
5. Wait for the child with `waitpid`.

Return the child's exit status (`0` to `255`). If the child was killed by a signal, return `128` plus the signal number, as the shell does. On failure return `-1`, with `errno` set by the call that failed:

- When no file descriptors are left, `pipe` fails with `EMFILE`, and no child must be started.
- When `fork` fails (`EAGAIN`), close both ends of the pipe.
- When `write` fails (`EPIPE` if the child closed the read end without reading everything), still close the write end and wait for the child, then return `-1` with `write`'s `errno`.

The tests check that the message arrives intact (also an empty one, and one of 256 KiB), that the child closes its copy of the write end, that it ends with `_exit` (unflushed `stdio` output must not be written twice), that the child is waited for, that the parent leaves no pipe end open, and the three failures above.

## Things to know

- The 256 KiB message does not fit in the 64 KiB buffer, so `write` blocks until the child reads. That is fine, because the child reads while the parent writes. Write the message in a loop anyway: `write` may write fewer bytes than you asked for.
- In the child, use `_exit`, not `exit` or `return`. `exit` flushes `stdio` buffers copied from the parent, and returning would run the rest of the parent's code in the child.
- `WIFEXITED(status)` and `WEXITSTATUS(status)` decode a normal exit, `WIFSIGNALED(status)` and `WTERMSIG(status)` a death by signal.
- The `EPIPE` test ignores `SIGPIPE`, so the failed `write` returns `-1` instead of killing your process.
- Close the pipe ends on error paths too, and save `errno` before cleanup calls that might change it.

## Summary

- Processes do not share memory after `fork`. To pass data, they go through a channel in the kernel, and a pipe is the simplest one.
- `pipe(fds)` gives you a read end, `fds[0]`, and a write end, `fds[1]`. Bytes flow one way, in order, with no message boundaries.
- A full pipe blocks the writer and an empty pipe blocks the reader, which keeps the two loosely in step.
- Call `pipe` before `fork`, then have each process close the end it does not use.
- `read` returns `0` only when every write end is closed. Writing with no reader left raises `SIGPIPE`, or fails with `EPIPE`.

Next, [Capture a Command's Output](#/ex/capture-output) points a child's standard output into a pipe and reads what the command prints.

## Useful man pages

`man 2 pipe`, `man 7 pipe`, `man 2 fork`, `man 2 _exit`, `man 2 waitpid`, `man 2 write`
