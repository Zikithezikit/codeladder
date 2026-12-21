# Reap Children

Write `run_children`: start several worker processes at once, then collect every one of them as it finishes, so that none is left behind as a zombie. This is how a build tool or a test runner keeps several jobs going in parallel.

## In this lesson

- Zombies you can see with `ps`, and who reaps an orphan
- Starting all the children before waiting for any of them
- `waitpid(-1, ...)`: collect whichever child ends next
- Telling the children apart by their pid
- When `waitpid` or `fork` fails: `EINTR`, `ECHILD` and `EAGAIN`

## Zombies

As you saw in [Wait for a Child](#/ex/wait-for-child), a child that has ended stays a **zombie**, a pid and a wait status kept by the kernel, until its parent waits for it. It runs no code, but it keeps its pid and still counts against the user's process limit (`ulimit -u`). A long-running program that forks and never waits slowly fills that limit, and in the end its `fork` fails. With one child that is easy to avoid. With many, the question is when to wait for each one.

You can watch a zombie from the shell. Here a subshell starts `sleep 1` in the background and then replaces itself with `sleep 3`. Now `sleep 3` is the parent, and `sleep` never calls wait:

```console
$ (sleep 1 & exec sleep 3) &
$ sleep 2; ps -o pid,ppid,stat,args | awk -v p=$! 'NR == 1 || $2 == p'
PID   PPID  STAT COMMAND
   64    62 Z    [sleep]
```

`awk` keeps the header and the children of `sleep 3` (`$!`). State `Z` marks the zombie, and its name is in brackets because it has no command line left. When `sleep 3` ends, its orphaned child is adopted by `init` (pid 1), or on some systems by a nearer process set up to adopt orphans, and that process reaps it. You cannot count on that in a program that keeps running, though: a parent that is still alive has to reap its own children.

## Start them all, then wait

To run jobs in parallel, the parent calls `fork` several times in a row and only then starts waiting. If it waited right after each `fork`, every job would run alone and the total time would be the sum of all of them.

```flow
[parent] --fork()--> [child 0]
[parent] --fork()--> [child 1]
[parent] --fork()--> [child 2]
```

Now, which child do you wait for first? The obvious loop waits for child 0, then child 1, then child 2, by pid. That does collect every exit code. But if child 2 ends after one second and child 0 after an hour, child 2 sits as a zombie for that whole hour, because the parent is blocked on child 0. With long-running workers that adds up.

## Wait for whichever child ends

`waitpid` with `-1` as the pid does not name a child. It blocks until *any* child of the process has ended, and tells you which one it was:

```call
pid = waitpid(-1, &status, 0)
pid: the child that was reaped, or `-1` with `errno` set
-1: any child of this process
&status: where its wait status goes
0: no options: block until one ends
```

Since the children end in any order, the return value is the only thing that tells you whose status you got. So when you fork, keep each child's pid in an array, at the child's own index. When `waitpid` returns a pid, search the array for it, and you have the index.

The status is read as in the earlier lessons: `WIFEXITED(status)` then `WEXITSTATUS(status)` for an exit code, or `WIFSIGNALED(status)` then `WTERMSIG(status)` for the signal that killed it. The shell's convention turns a killed child into `128 + the signal number`.

How many times do you call it? Once per child you started. Count the children still running, and stop when the count reaches `0`.

## Demo: a race of sleepers

This program starts one child per command-line argument. Each child sleeps that many seconds and exits with that number as its code. The parent reports each child as it reaps it, with the time since the start.

```c race.c
/* race.c: start one sleeper per argument and report
   each one as it finishes. */
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    time_t start = time(NULL);

    for (int i = 1; i < argc; i++) {
        int secs = atoi(argv[i]);
        pid_t pid = fork();
        if (pid == -1) {
            perror("fork");
            break;
        }
        if (pid == 0) {
            sleep(secs);
            _exit(secs);
        }
        printf("started %d: %d s\n", (int)pid, secs);
    }

    int status;
    pid_t pid;
    while ((pid = waitpid(-1, &status, 0)) > 0) {
        long t = (long)(time(NULL) - start);
        if (WIFEXITED(status))
            printf("reaped %d: exit %d at %ld s\n",
                   (int)pid, WEXITSTATUS(status), t);
        else
            printf("reaped %d: signal %d at %ld s\n",
                   (int)pid, WTERMSIG(status), t);
    }
    if (errno != ECHILD)
        perror("waitpid");
    return 0;
}
```

1. The first loop only forks. The parent never waits inside it, so all the sleepers run at the same time.
2. The child sleeps and leaves with `_exit`, not `exit`. It got a copy of the parent's stdio buffers. When the output goes to a pipe or a file, that copy can still hold unprinted `started` lines, and `exit` would flush it and print them twice.
3. If `fork` fails, the loop stops starting children. The children already running are still reaped by the second loop.
4. The second loop calls `waitpid(-1, ...)` and gets the children in the order they end, not the order they were started.
5. This program has no other children, so it simply loops until `waitpid` fails with `ECHILD`: nothing left to wait for. It installs no signal handlers, so it does not deal with `EINTR`.
6. It only prints the pid. It never needs to know which argument a child belonged to.

Compile it and run it. Then kill a child halfway (`pkill -n race` sends `SIGTERM` to the newest process named `race`; by then the one-second child is gone, so that is the four-second sleeper), and lower the process limit so that `fork` fails:

```console
$ gcc -Wall -Wextra -o race race.c
$ ./race 3 1 2
started 23529: 3 s
started 23530: 1 s
started 23531: 2 s
reaped 23530: exit 1 at 1 s
reaped 23531: exit 2 at 2 s
reaped 23529: exit 3 at 3 s
$ ./race 4 1 & sleep 2; pkill -n race; wait
started 23672: 4 s
started 23673: 1 s
reaped 23673: exit 1 at 1 s
reaped 23672: signal 15 at 2 s
$ (ulimit -u 1; ./race 1 2)
fork: Resource temporarily unavailable
```

The first run took three seconds, not six: the sleepers overlapped, and each was reaped the moment it ended. `SIGTERM` is signal 15 on Linux. With `ulimit -u 1` this user already has more processes than allowed, so the very first `fork` fails with `EAGAIN`.

## When waiting or forking fails

Three errors matter here, two from `waitpid` and one from `fork`:

- `EINTR`: a signal arrived while the parent was blocked, and its handler was installed without `SA_RESTART`. No child was reaped. Call `waitpid` again.
- `ECHILD`: the process has no children left at all. Counting the children still running tells you when to stop without relying on it.
- `fork` itself fails with `EAGAIN` when the user hits the limit on processes (`ulimit -u`). The children already started are still running, so they must still be waited for, or they become zombies. Save `errno` from `fork` before you wait, because the wait loop may change it.

## Your turn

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

The tests check each code at its index, that `work` runs once in each child and never in the parent, that buffered output is written once, and children killed by signals. They also check that all children run at the same time, that a child that ends early is collected while another one is still running, that a `waitpid` interrupted by a signal is retried, that `n == 0` does nothing, and that a `fork` failing with `EAGAIN`, first or later, leaves no child unreaped.

## Things to know

- `waitpid(-1, ...)` collects *any* child of the process, including ones you did not start. Code that uses it should own all of its process's children; that is why this function assumes the caller has none.
- `int (*work)(int index)` is a pointer to a function: call it like a function, `work(i)`. The child calls it; the parent never does.
- Keep the pids in an array of `n` `pid_t` that you `malloc` (if `malloc` fails, return `-1`: it has set `errno` to `ENOMEM`), and free it before returning.
- Waiting for the children in the order you started them would collect every exit code too, but the tests check that a child that ends early is reaped while another one is still running.

## Summary

- A child that has ended stays a zombie, holding its pid and status, until its parent waits for it.
- To run children in parallel, fork them all first, then wait.
- `waitpid(-1, &status, 0)` reaps whichever child ends next and returns its pid; keep the pids to know which child it was.
- Count the children still running to know when you are done. Retry on `EINTR`.
- When `fork` fails with `EAGAIN`, stop forking, but still reap every child you started.

That ends the Processes unit. Next, [Send a Message Through a Pipe](#/ex/pipe-message) gives a parent and child a way to pass data, not just an exit code.

## Useful man pages

`man 2 fork`, `man 2 waitpid`, `man 2 _exit`, `man 2 getrlimit`
