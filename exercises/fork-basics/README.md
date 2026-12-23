# Fork Basics

Create your first processes with `fork`: one call, two processes, and two different return values that tell each process which one it is. Every shell command, server and build tool on Linux starts its work this way.

## In this lesson

- What a process is: a program that runs, plus everything it holds
- Process IDs, and how `getpid` and `getppid` tell you who you are
- `fork`: one process calls it, two processes return from it
- What the child copies from its parent, and why you can't predict who runs first
- Waiting for a child with `waitpid`
- Ending a child with `_exit`, not `exit`

## What a process is

A **program** is a file of instructions on disk; by itself it does nothing. A **process** is a program that is running. Start the same program twice and you get two processes, each with its own state.

```flow
[program file on disk] --start--> [process 812]
[program file on disk] --start again--> [process 813]
```

Think of the process as a container the kernel keeps for a running program. It holds:

- a **process ID** (pid), a number no other running process has at the same time
- the user it runs as, and its current directory
- its open file descriptors and its environment variables
- its memory: the code, the global variables, the heap that `malloc` uses, and the stack of local variables

Every process except the very first one was made by another process, its **parent**. When you type `./prog` in a shell, the shell is the parent of the new process.

## Process IDs

Two calls tell a process where it stands. Neither takes arguments, and neither can fail.

```call
me = getpid()
me: the calling process's own ID
```

```call
parent = getppid()
parent: the ID of the process that made this one
```

Both return a `pid_t`, a signed integer type; cast it to `int` to print it with `%d`. In a shell, `echo $$` prints the shell's own pid, so you can check that a program you start reports it as its parent.

## One call, two returns

`fork` is the classic way to create a new process. It takes no arguments. The kernel makes a copy of the calling process, so when the call finishes there are two processes running the same code, both just returning from the same `fork`.

```call
pid = fork()
pid: the child's ID in the parent; `0` in the child; `-1` on error
fork: copies the process that calls it
```

The original is the **parent**, the copy is the **child**. They have the same code and the same variables, so the return value is how each one learns which it is:

```flow
{one process} --fork(): child's pid--> [parent]
{one process} --fork(): 0--> [child]
```

That's why `fork` almost always sits right before an `if`:

```c
pid_t pid = fork();
if (pid == -1) {
    /* no child was made; errno says why */
} else if (pid == 0) {
    /* only the child runs this */
} else {
    /* only the parent runs this; pid is the child's ID */
}
```

A child's pid is always greater than `0`, so `0` can never be confused with a real child. If `fork` fails, there's only one process, the parent, and it gets `-1`. The usual reason is `EAGAIN`: the user already has as many processes as the system allows.

## Two copies, side by side

The child gets a **copy** of the parent's memory, its open file descriptors and its stdio buffers. From the moment `fork` returns, the copies are separate: a variable that the child changes stays unchanged in the parent, and the other way around. The child also gets its own new pid, and its `getppid()` is the pid of the process that called `fork`.

Both processes now run at the same time, and the kernel's scheduler decides which one goes first. You can't know. Run the same program twice and the parent's output may come first once and the child's the next time. If the order matters, the parent has to wait:

```call
r = waitpid(pid, NULL, 0)
r: the pid that ended, or `-1` on error
pid: the child to wait for
NULL: no exit status wanted here
0: no options: block until it ends
```

Waiting does two jobs. It makes the parent sleep until that child has ended, so everything the child did is finished. And it lets the kernel throw away the child's last record. A child that has ended but hasn't been waited for stays in the process table as a **zombie**. The next lesson looks at waiting, and at the status it reports, in detail.

## Demo: two copies of one variable

This program sets a variable, forks, and lets each copy change the variable its own way. Each process prints its pid and its parent's pid.

```c twins.c
/* twins.c: fork, then change a variable in both copies. */
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

int main(void) {
    int count = 100;

    printf("start:  pid %d, parent %d, count %d\n",
           (int)getpid(), (int)getppid(), count);
    fflush(stdout);

    pid_t pid = fork();
    if (pid == -1) {
        perror("twins: fork");
        return 1;
    }
    if (pid == 0) {
        count += 1;
        printf("child:  pid %d, parent %d, count %d\n",
               (int)getpid(), (int)getppid(), count);
        fflush(stdout);
        _exit(0);
    }

    waitpid(pid, NULL, 0);
    count -= 1;
    printf("parent: pid %d, made %d, count %d\n",
           (int)getpid(), (int)pid, count);
    return 0;
}
```

1. Before the fork, the program prints one line and calls `fflush(stdout)`. That empties the stdio buffer now, so there's nothing left in it for the child to copy. The next section shows why that matters.
2. `fork()` returns twice. The `-1` test comes first: if `fork` failed, there's no child, and `perror` prints the reason from `errno`.
3. In the child, `pid` is `0`. The child adds `1` to its copy of `count`, prints, flushes its own line out, and ends with `_exit(0)`. It never reaches the parent's code below.
4. Only the parent gets past the `if`. `waitpid` holds it until the child has ended, so the child's line always comes before the parent's. Then the parent takes `1` off its own `count`.

Compile it, note the shell's pid and run it. Then run it into a pipe, and last with a process limit that makes `fork` fail:

```console
$ gcc -Wall -Wextra -o twins twins.c
$ echo $$
15798
$ ./twins
start:  pid 15804, parent 15798, count 100
child:  pid 15805, parent 15804, count 101
parent: pid 15804, made 15805, count 99
$ ./twins | cat
start:  pid 15806, parent 15798, count 100
child:  pid 15808, parent 15806, count 101
parent: pid 15806, made 15808, count 99
$ (ulimit -u 1; ./twins)
start:  pid 15809, parent 15798, count 100
twins: fork: Resource temporarily unavailable
```

Check the numbers. The program's parent is the shell. The child's parent is the program. The child ends with `101` and the parent with `99`: they started from the same `100` but changed separate copies. Your pids will differ from run to run. In the last run, `ulimit -u 1` allows your user only one process, and you already run more than that, so `fork` fails with `EAGAIN` and no child line appears.

## Ending a child with `_exit`

A child must end on purpose. If it falls out of the `if` and returns from your function, it carries on running the caller's code as a second copy of the program: two processes doing the work meant for one.

End it with `_exit`, not `exit`. Both end the process with a status the parent can read, but `exit` first flushes the stdio buffers, and the child's buffers are copies of the parent's. Any text the parent had printed but not yet flushed gets written twice: once by the child's `exit`, once later by the parent. On a terminal you rarely notice, because `stdout` is flushed at each newline. Into a pipe or a file, it's flushed only when the buffer fills or the program ends. You can see it on a terminal too: delete the first `fflush(stdout)` from `twins.c`, take the `\n` out of the `printf` above it, and run it again. The `start` text shows up twice, because the child's `fflush` writes the copied text along with its own.

`_exit` ends the process at once and throws its stdio buffers away. So a child that prints with stdio must flush its own output before calling `_exit`, as the demo does, or write with `write` instead.

## Your turn

```c
pid_t spawn_child(int exit_code);
pid_t fork_and_report(const char *path);
```

`spawn_child`:

- Call `fork`. In the child, end at once with `_exit(exit_code)`.
- In the parent, return the child's process ID (what `fork` returned). Do not wait: the caller waits.
- If `fork` fails, return `-1`.

`fork_and_report`:

- Call `fork`. The child creates or truncates the file at `path` (mode `0644`), writes exactly one line and ends with `_exit(0)` (or `_exit(1)` if it could not create or write the file):
  ```
  child pid=<getpid()> ppid=<getppid()>
  ```
- The parent waits for that child with `waitpid(pid, NULL, 0)`, then opens the same file with `O_WRONLY | O_APPEND` (no `O_CREAT`), adds this line and closes the file:
  ```
  parent pid=<getpid()> child=<the child's pid>
  ```
- Return the child's pid. Return `-1` with `errno` set if `fork`, `waitpid`, or the parent's `open` or `write` fails. When the child could not create the file, the parent's `open` fails with `ENOENT`, which is what the tests expect. Even then, wait for the child before returning.
- Use `snprintf` to build each line, then `write` it.

The tests try exit codes `0`, `7`, `42` and `255`, check that the child never returns and that buffered stdio text is written once, compare the report (new and replacing an old file) with the real pids, check the child was waited for, and use a path in a missing directory to get `ENOENT`.

## Things to know

- In `fork_and_report`, the child's `getppid()` is the parent's `getpid()`. The tests build the expected file from the real pids, so both lines must be exact, each ending in `\n`.
- Waiting before the parent's `open` is what puts the child's line first.
- The tests leave text in a `FILE` buffer before they call your functions and then check it was written once. A child ending with `exit` fails that test.
- If a child returns from your function, the tests notice: they make it leave a mark and stop it before it runs the rest of the test.
- To check that the child was waited for, the tests call `waitpid` on it again and expect `ECHILD`: it's no longer a child to wait for.

## Summary

- A process is a running program plus its resources: a pid, open descriptors, an environment and its own memory.
- `getpid` returns your own pid and `getppid` your parent's. Neither can fail.
- `fork` copies the calling process. The parent gets the child's pid, the child gets `0`, and a failure gives `-1` with no child.
- After `fork`, the two processes have separate copies of memory and run in no fixed order. `waitpid` makes the parent wait for a child and removes the child's zombie entry.
- End a child with `_exit`, never by returning or with `exit`, so it neither runs the caller's code nor flushes copied stdio buffers.

Next, [Wait for a Child](#/ex/wait-for-child) looks closely at `waitpid` and the status it reports.

## Useful man pages

`man 2 fork`, `man 2 getpid`, `man 2 getppid`, `man 2 _exit`, `man 2 waitpid`
