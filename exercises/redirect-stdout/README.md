# Redirect Standard Output

When a shell runs `cmd > out.txt`, it points descriptor 1 of `cmd` at the file before the program even starts. Write `redirect_stdout`, which does the same inside a running program for the length of one function call, and then puts the original standard output back.

## In this lesson

- Standard output is only descriptor 1, and `printf` writes to it
- Copying a descriptor with `dup`, so you can keep the original
- Pointing a descriptor at another file with `dup2`
- The stdio buffer, and why you `fflush` before every switch
- Putting standard output back afterwards

## Standard output is descriptor 1

`printf`, `puts` and `putchar` don't know about terminals or files. They collect text in a buffer inside your process, the `stdout` stream, and from time to time hand it to `write(1, ...)`. Where the text ends up depends only on what descriptor 1 refers to at that moment:

```flow
[printf()] --> [stdout buffer] --write(1, ...)--> {fd 1} --> [terminal or file]
```

A process normally starts with three descriptors: `0` for standard input, `1` for standard output and `2` for standard error. The kernel keeps a descriptor table for your process, and each numbered entry points at an open file. So if you make entry 1 point at a different open file, every later write to descriptor 1 goes there, from `printf` and from `write` alike. No code that prints needs to change.

That's all a shell does for `>`: it opens the file and makes it descriptor 1 of the new program. You'll do the same with two calls, `dup` and `dup2`.

## Copying a descriptor with dup

```call
copy = dup(fd)
copy: a new descriptor, the lowest free number; `-1` on error
fd: the descriptor to copy
```

After `dup`, two numbers refer to the **same** open file. They share the file offset and status flags such as `O_APPEND`, so a write through either one moves the same position forward. Closing one leaves the other working: the open file only goes away when its last descriptor is closed.

```flow
{fd 1} --> [terminal]
{fd 4, from dup(1)} --> [terminal]
```

This is how you keep a way back. Before you point descriptor 1 somewhere else, `dup(1)` gives you a spare handle on the original standard output. Without it, the terminal (or whatever file the shell gave you) would be closed and lost when you replace descriptor 1.

## Pointing a descriptor at another file with dup2

```call
r = dup2(oldfd, newfd)
r: `newfd` on success, `-1` on error
oldfd: the descriptor to copy
newfd: the number that should refer to it
```

`dup2` is `dup` with a chosen number. If `newfd` is already open, `dup2` closes it first, quietly, and in the same step makes it refer to what `oldfd` refers to. If `oldfd` isn't open, it fails with `EBADF` and leaves `newfd` alone. If both numbers are the same and `oldfd` is open, it does nothing and returns `newfd`.

So `dup2(fd, 1)` redirects standard output to the file behind `fd`:

```flow
[open() gives fd 3] --dup2(3, 1)--> {fd 1 and fd 3: the file} --close(3)--> {fd 1: the file}
```

After the `dup2` you hold two descriptors for the file, and you only need one of them. Close `fd`; descriptor 1 keeps the file open. A descriptor you forget is a leak: it stays open until the process ends.

## The stdio buffer

The `stdout` buffer lives in your process's memory, and the kernel doesn't know it exists. When text leaves it depends on what standard output is:

- to a terminal, `stdout` is **line buffered**: each newline sends the line out;
- to a file or a pipe, it is **fully buffered**: text waits until the buffer fills, until you call `fflush(stdout)`, or until the program exits;
- `stderr` is **unbuffered**: each call writes at once.

The C library picks the mode once, when the stream is first used, by looking at what descriptor 1 is then. It doesn't look again after you move descriptor 1, so a program that started on a terminal stays line buffered while its output goes to a file. Line buffered or fully buffered, text without a newline waits in the buffer. (musl, the C library of the Linux in this page, looks at its first write. So there a program's first line goes out at once, even into a file or a pipe, and only what comes after it waits.)

```call
r = fflush(stream)
r: `0`, or `EOF` with `errno` set
stream: the stream whose buffer to write out now
```

Here's the trap. The buffer doesn't remember which file its text was meant for. Text still waiting in it when you switch descriptor 1 is written to whatever descriptor 1 means at the moment of the real `write`. So you flush **before** each switch: once so the old text goes to the old place, and again so the new text goes to the new place before you switch back.

## Demo: a program that logs quietly

This program sends both its standard output and its standard error into a log file, like `> run.log 2>&1` in the shell. It keeps a copy of the terminal so it can still say "done" there at the end.

```c quiet.c
/* quiet.c: send stdout and stderr to a log file. */
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    if (argc != 2) {
        fprintf(stderr, "usage: quiet LOGFILE\n");
        return 2;
    }
    int log = open(argv[1], O_WRONLY | O_CREAT | O_APPEND,
                   0644);
    if (log == -1) {
        perror("quiet: open");
        return 1;
    }
    int tty = dup(2);              /* keep the terminal */
    printf("log is fd %d, saved terminal is fd %d\n",
           log, tty);
    fflush(stdout);                /* goes out now */
    printf("working... ");         /* no newline: waits */

    dup2(log, 1);                  /* 1 now means the log */
    dup2(log, 2);                  /* and so does 2 */
    close(log);

    fprintf(stderr, "note: printed to stderr\n");
    printf("finished\n");

    dprintf(tty, "quiet: done, see %s\n", argv[1]);
    close(tty);
    return 0;
}
```

1. `open` uses `O_APPEND`, so each run adds to the log instead of replacing it. In a fresh program it returns `3`, the lowest free number.
2. `dup(2)` copies standard error before anything changes. It gets `4`, and it still refers to the terminal after the redirection.
3. `fflush(stdout)` pushes the first line out while descriptor 1 is still the terminal. The next `printf` has no newline and no flush after it, so `working... ` is still in the buffer when the switch comes. That's the trap, set on purpose.
4. The two `dup2` calls point descriptors 1 and 2 at the log, like `> run.log 2>&1`. Now three descriptors share one open file, so `close(log)` drops the one nobody uses.
5. The note goes through unbuffered `stderr`, so it reaches the log at once. `finished` joins the text already waiting in the `stdout` buffer.
6. `dprintf` is `printf` for a descriptor number. It writes to the saved copy, so the last message reaches the terminal.

Compile it, run it, and look at the log. Then give it a path whose directory doesn't exist:

```console
$ gcc -Wall -Wextra -o quiet quiet.c
$ ./quiet run.log
log is fd 3, saved terminal is fd 4
quiet: done, see run.log
$ cat run.log
note: printed to stderr
working... finished
$ ./quiet no/such/dir/run.log
quiet: open: No such file or directory
```

`working... ` was printed while descriptor 1 was still the terminal, yet it never showed up there. It sat in the buffer, and by the time the buffer was written out, descriptor 1 meant the log. It even arrived after the note that was printed later, because `stderr` has no buffer to wait in. Nothing was lost, but the text went to the wrong place. In your function, a `fflush(stdout)` before the switch is what keeps such text on the original standard output.

## Putting it back

The demo never restores anything, because it ends right after. A function that redirects must leave the process as it found it. That takes the saved copy from `dup`: `dup2(saved, 1)` makes descriptor 1 the original standard output again. Then the saved copy is extra, so you close it too. Each call keeps its own saved copy in a local variable. Because of that, a redirection inside a redirection works by itself: the inner call saves the outer file and puts it back.

## Your turn

```c
int redirect_stdout(const char *path, void (*callback)(void *arg), void *arg);
```

1. Open `path` for writing: create it with permissions `0644` if needed (exactly `0644`: the tests set the umask to `0`), and truncate it if it exists.
2. Make descriptor 1 refer to that file, keeping a way back to the original standard output.
3. Call `callback(arg)`. Everything it writes to standard output, with `write(1, ...)` or with `printf`, must end up in the file.
4. Make descriptor 1 refer to the original standard output again.

Also:

- Output that `printf` buffered **before** the call must go to the original standard output, not into the file. Output the callback buffered must go into the file, not after it.
- Close every extra descriptor you created. Afterwards the same descriptors are open as before.
- Return `0` on success. On failure return `-1` with `errno` set by the call that failed. If the file cannot be opened, do not call the callback and leave standard output alone.
- The callback may call `redirect_stdout` itself; that nested redirection must work too.

The tests send text through `write` and through `printf` (including a last line with no newline), check that earlier buffered text stays out of the file and that standard output is restored, truncate an old file and check the mode of a new one, count open descriptors over three calls, nest two redirections, start a child process inside the callback, and expect `ENOENT` for a file in a missing directory.

## Things to know

- A callback that ends with `printf` text and no newline leaves that text in the `stdout` buffer when it returns. Only a `fflush(stdout)` before you restore descriptor 1 puts it into the file.
- Child processes inherit descriptors. Output from a child that the callback starts lands in the file as well. The tests check this.
- When `open` fails, nothing has changed yet: return `-1` before you touch descriptor 1. When a later step fails, close what you opened and keep `errno` from the call that failed, as in [Explain errno](#/ex/explain-errno).

## Summary

- `printf` and friends write to descriptor 1. Change what descriptor 1 refers to, and all of them follow.
- `dup(fd)` makes a second descriptor, the lowest free number, for the same open file.
- `dup2(oldfd, newfd)` makes `newfd` refer to what `oldfd` refers to, closing `newfd` first if it was open.
- After `dup2`, close the descriptor you no longer need; save the original with `dup` and restore it with `dup2`.
- `stdout` keeps text in a buffer in your process, line by line on a terminal and in big blocks for a file or pipe. `fflush(stdout)` before each switch, or text lands in the wrong place.

Next, [File Info](#/ex/file-info) leaves descriptors behind and asks the file system about a file: its type, size and permissions.

## Useful man pages

`man 2 dup`, `man 2 dup2`, `man 3 fflush`, `man 3 stdout`, `man 3 setvbuf`, `man 2 open`
