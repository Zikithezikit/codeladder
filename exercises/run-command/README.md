# Run a Command

Write `run_command`, the heart of every shell: `fork` a child, turn it into another program with `execvp`, and wait for it to finish. With it, your C code can start any program on the system.

## In this lesson

- What `exec` does: a new program in the same process
- The `exec` family, and why a shell uses `execvp`
- What to do when `exec` fails, and the exit code `127`
- The shell's cycle: `fork`, `exec`, `wait`
- Turning the way the child ended into the number the shell keeps in `$?`

## A new program in the same process

After `fork` you have two processes, but both still run the same program. To run something else, the child calls `exec`. `exec` does not create a process. It throws away the program the current process is running, loads a new one from a file, and starts it from its `main`.

```flow
[pid 4021: your program] --execvp()--> [pid 4021: ls]
```

Some things are replaced and some stay:

- Replaced: the code, the global data, the heap and the stack. Every variable is gone, and so is every stdio buffer that was not flushed yet.
- Kept: the process ID and the parent, the open file descriptors (except those marked close-on-exec), the current directory, and the environment unless you pass a new one.

This is why a shell forks first. If the shell called `exec` itself, it would turn into `ls`, and when `ls` ended there would be no shell left to print the next prompt.

## The exec family

Underneath, the kernel's system call for this is `execve`. The C library wraps it in a family of functions whose names tell you how they differ:

- `l` or `v`: you pass the arguments as a **l**ist of separate parameters, or as a **v**ector (an array).
- `p`: the library searches the directories of `$PATH` for the program, like the shell does.
- `e`: you pass a new **e**nvironment. Without it, the program gets yours.

A shell has a command name like `ls` and an array of words, so it wants `execvp`:

```call
r = execvp(file, argv)
r: only seen if the call failed: `-1`, with `errno` set
file: the program; searched in `$PATH` unless it has a `/`
argv: the program's arguments, ending with a `NULL` pointer
```

The array becomes the `argv` of the new program's `main`, including `argv[0]`. By convention `argv[0]` is the program's name, so you usually pass the same string twice: `execvp(argv[0], argv)`.

```c
char *words[] = {"ls", "-l", "/tmp", NULL};
execvp(words[0], words);
```

No shell is involved. Each string reaches the program exactly as it is, spaces included: `"-l /tmp"` as one element would be a single, strange argument. When you want shell features such as `>`, `|` or `$1`, run a shell and give it the command line: `{"sh", "-c", "ls > list.txt", NULL}`.

## When exec comes back

A successful `exec` never returns: the code that called it no longer exists. So any line after `execvp` runs only when it failed, and you do not need to check its return value. The usual reasons are `ENOENT` (no such file, or not found in any `$PATH` directory) and `EACCES` (the file exists but you may not execute it).

```flow
[child] --execvp() works--> [the new program runs]
[child] --execvp() fails--> [_exit(127)]
```

The failed child is still a copy of your program, and it must end right away. Shells end it with exit code `127`, which means "command not found". End it with `_exit`, never with `exit` and never by returning:

- `exit` flushes the stdio buffers. The child's buffers are copies of the parent's, so text waiting in them would be written twice: once by the child now, once by the parent later.
- Returning from your function hands control back to the caller. Then two processes would go on running the caller's code, two copies of the shell or of the test.
- `_exit` ends the process at once, and the parent sees the code you gave it.

## Demo: run a command in another directory

`indir DIR CMD [ARG]...` changes into `DIR` and then becomes `CMD`. It never forks: the command takes over the process, so you can see what `exec` keeps.

```c indir.c
/* indir.c: run a command inside another directory. */
#include <stdio.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc < 3) {
        fprintf(stderr, "usage: indir DIR CMD [ARG]...\n");
        return 2;
    }
    if (chdir(argv[1]) == -1) {
        perror(argv[1]);
        return 1;
    }

    printf("indir: pid %d\n", (int)getpid());
    fflush(stdout);

    /* argv + 2 is {CMD, ARG..., NULL}: a whole vector. */
    execvp(argv[2], argv + 2);

    /* Still here: the exec failed. */
    perror(argv[2]);
    return 127;
}
```

1. `chdir` changes this process's current directory. The directory survives `exec`, so the command starts inside `DIR`.
2. The program prints its PID before the `exec`. The `fflush` matters: when standard output is a pipe or a file, the line is still in the stdio buffer, and `exec` throws that buffer away with the rest of the program's memory.
3. The array that `main` got ends with a `NULL` pointer, so from `argv[2]` on it is already a complete vector: the command name, its arguments, then `NULL`. `argv + 2` points there, and the command name also becomes the new program's `argv[0]`.
4. After `execvp` there is only the failure path. `perror` names the reason, and the program ends with `127` like a shell would. Returning from `main` is fine here: this program never calls `fork`, so no other process holds a copy of its buffers or runs its code. In a forked child you would call `_exit(127)`.

Compile it and try it. The last two runs fail: `/etc/hostname` exists but is not executable, and `/etc/passwd` is not a directory:

```console
$ gcc -Wall -Wextra -o indir indir.c
$ ./indir /tmp sh -c 'echo "pid $$ in $PWD"'
indir: pid 19090
pid 19090 in /tmp
$ ./indir / sh -c 'exit 3'; echo "status $?"
indir: pid 19095
status 3
$ ./indir / no-such-cmd; echo "status $?"
indir: pid 19097
no-such-cmd: No such file or directory
status 127
$ ./indir /etc ./hostname; echo "status $?"
indir: pid 19099
./hostname: Permission denied
status 127
$ ./indir /etc/passwd ls; echo "status $?"
/etc/passwd: Not a directory
status 1
```

The shell `sh` printed the same PID as `indir`: it ran in the same process. The exit code `3` reached your shell directly, because the process that ended was the one your shell had started. The `./hostname` run failed with `EACCES`, and the missing command with `ENOENT`.

## Fork, exec, wait

A shell puts the pieces together for every command you type:

```flow
[shell] --fork()--> [child] --execvp()--> [ls]
[ls] --exit(0)--> {wait status} --waitpid()--> [shell]
```

The parent waits with `waitpid`, as in [Wait for a Child](#/ex/wait-for-child):

```call
w = waitpid(pid, &status, 0)
w: the child's pid, or `-1` with `errno` set
pid: the child that `fork` returned
&status: where the kernel stores how the child ended
0: no options: block until the child has ended
```

Two details turn this into a reliable function:

- A blocked `waitpid` can fail with `EINTR`. That happens when a signal arrives and its handler was installed without `SA_RESTART`. Nothing is wrong with the child, which is still running: call `waitpid` again. Any other error is real.
- The shell reports how the command ended as one number, `$?`. If the child exited, that is its exit code, `WEXITSTATUS(status)`. If a signal killed it, the shell uses `128` plus the signal number, `128 + WTERMSIG(status)`: that is why `$?` is `137` after `kill -9`. You decoded these statuses in [Decode a Wait Status](#/ex/decode-status).

## Your turn

```c
int run_command(char *const argv[]);
```

- `argv` is a `NULL`-terminated argument vector, for example `{"sh", "-c", "exit 42", NULL}`. `argv[0]` is the program to run.
- `fork` a child. In the child, call `execvp(argv[0], argv)`. `execvp` searches `$PATH` for the program unless `argv[0]` contains a `/`.
- If `execvp` returns, it failed (program not found, not executable...). End the child with `_exit(127)`, the code shells use for "command not found".
- In the parent, wait for the child with `waitpid`. If `waitpid` fails with `EINTR`, call it again.
- Return what the shell would put in `$?`: the exit code if the program exited, or `128 + the signal number` if a signal killed it.
- Return `-1` with `errno` set if `fork` or `waitpid` fails. The tests make `fork` fail with `EAGAIN` by lowering the limit on the number of processes (`ulimit -u`).

The tests run `true`, `false` and `sh -c "exit 42"`, a program given by path, and an argument with a space in it. They try a missing program (by name and by path) and a file that is not executable, children killed by `SIGKILL` and `SIGTERM`, a `waitpid` interrupted again and again by a timer signal, and a `fork` that fails with `EAGAIN`.

## Things to know

- The tests check that a failed `exec` ends the child with `_exit`: they leave text in a parent's stdio buffer and check it is written only once, and they notice a child that returns from `run_command`.
- The arguments go to the program unchanged: in the tests, `"hello world"` must arrive as one argument, not two.
- Real shells go one step further: they exit with `126` when the program exists but cannot be executed (`errno` is `EACCES`). Here every failed `exec` gives `127`.

## Summary

- `exec` replaces the program in the current process. The PID, open descriptors and current directory stay; the memory, including stdio buffers, does not.
- In `execvp`, `v` means the arguments come as a `NULL`-terminated array and `p` means `$PATH` is searched unless the name has a `/`. No shell splits or expands anything.
- A successful `exec` never returns. After a failed one, the child ends with `_exit(127)`: not `exit`, not `return`.
- The shell's cycle is `fork`, `exec` in the child, `waitpid` in the parent. Retry `waitpid` on `EINTR`.
- `$?` is the exit code, or `128` plus the signal number for a killed child.

Next, [Reap Children](#/ex/reap-children) starts several children at once and collects each one as it finishes.

## Useful man pages

`man 3 execvp`, `man 2 execve`, `man 2 fork`, `man 2 waitpid`, `man 2 _exit`
