# Explain errno

Every system call can fail, and a careful program has to notice when one does and say why. Write two small functions that read `errno` the right way and turn it into a message a person can act on.

## In this lesson

- Why this unit is about failure: calls fail, or do less than you asked
- How a system call reports failure: a `-1` return, then the reason in `errno`
- Error numbers and their names, such as `ENOENT` and `EACCES`
- Turning a number into words with `strerror` and `perror`
- Why you copy `errno` before you do anything else

## When calls go wrong

Since [Write a Message](#/ex/write-message) you have tested return values for `-1`, and since [Read a Whole File](#/ex/read-file) you have saved `errno` around your cleanup. This unit looks at failure head on. A file is missing, a disk fills up, a user has no permission, a pipe's reader goes away: good code keeps working, or fails cleanly and says why. It covers error reporting (this lesson), calls that do only part of the job (the next one), and moving descriptors around so output lands where you want it (the last one).

Remember that C has no exceptions. A system call cannot jump out of your function when something breaks. It just returns, and the return value is the only signal you get. If you do not look at it, the failure passes by silently and your program carries on with a descriptor that is `-1` or a buffer that was never filled.

## How a call reports failure

Most system calls that return a number on success return `-1` on failure. Library functions that return a pointer, such as `fopen` and `malloc`, return `NULL` instead. Either way, the return value only says *that* the call failed. The reason goes somewhere else:

```flow
[your program] --open()--> [C library] --system call--> {kernel}
{kernel} --error code--> [C library] --returns -1, sets errno--> [your program]
```

The kernel hands the C library an error code. The library's wrapper stores that code in `errno` and gives you `-1`. So checking an error is always two steps: test the return value, and only then look at `errno`.

```call
fd = open(path, O_RDONLY)
fd: a new descriptor, or `-1` if it failed
path: the file to open
O_RDONLY: open it for reading only
```

You will often see the call and the test on one line: `if ((fd = open(path, O_RDONLY)) == -1)`. The inner parentheses matter. Without them, `==` binds first, and `fd` gets the result of the comparison, `0` or `1`, instead of the descriptor.

## errno and error numbers

`errno` comes from `<errno.h>`. It behaves like an `int` variable, and each thread has its own copy, so one thread's failure never clobbers another's. After a failure it holds a small positive number. You never write the numbers yourself; `<errno.h>` gives each one a name:

- `ENOENT`: no such file or directory
- `EACCES`: permission denied
- `ENOTDIR`: a part of the path that should be a directory is not
- `EISDIR`: the path is a directory, and you asked to write to it
- `EEXIST`: `O_CREAT | O_EXCL` found that the file already exists

`man 3 errno` lists the rest. Section 2 of the manual describes system calls and section 3 describes C library functions, and each system call's page has an ERRORS part that says which numbers it can give you and when.

Two rules keep you out of trouble. First, `errno` only means something right after a call has **reported** a failure. A successful call does not reset it to `0`, and it is even allowed to change it. So never use `errno` to decide *whether* a call failed; use the return value. Second, `errno` is shared by every call you make. The next `printf`, `close` or `malloc` may overwrite it. If you need the value after another call, copy it first.

## From numbers to words

A number like `13` means nothing to a user. The C library can describe it:

```call
msg = strerror(err)
msg: a text describing the error; do not change it
err: an error number such as `ENOENT`
```

```call
perror(context)
context: printed first, then `: ` and the text
```

`perror` reads `errno` itself and writes one line to standard error: your context, a colon and a space, the description, and a newline. With a `NULL` or empty context it writes only the description. `strerror` gives you the text to place in a message of your own design.

Error messages go to standard error, descriptor `2`, not standard output. That way a user who redirects a program's output into a file still sees the errors on the screen, and the file does not fill up with them.

The exact wording of each message belongs to the C library. glibc and musl describe some errors differently, so programs and tests should compare error **numbers**, never message strings.

## Demo: a mkdir that explains itself

This program makes each directory you name on its command line. It treats one error, "already exists", as fine and reports any other with its description and number.

```c mkdirs.c
/* mkdirs.c: make every directory named in the arguments. */
#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

int main(int argc, char *argv[]) {
    int failed = 0;

    for (int i = 1; i < argc; i++) {
        if (mkdir(argv[i], 0755) == 0) {
            printf("made %s\n", argv[i]);
            continue;
        }
        int err = errno;           /* copy it right away */
        if (err == EEXIST) {
            printf("%s already exists\n", argv[i]);
            continue;
        }
        fprintf(stderr, "mkdirs: %s: %s (errno %d)\n",
                argv[i], strerror(err), err);
        failed++;
    }
    return failed > 0;
}
```

1. `mkdir` returns `0` on success and `-1` on failure. The `if` tests the return value first; `errno` is not looked at on the success path.
2. The first thing after the failure is `int err = errno;`. From here on the program uses `err`, so the `printf` and `fprintf` calls cannot spoil the reason.
3. `err == EEXIST` compares against the name, not a number or a message. That is how a program reacts differently to different failures.
4. The report goes to `stderr` and includes the program name and the path, so a user knows which of several arguments failed. `strerror(err)` turns the number into words.
5. The exit status is `1` if anything failed, so a script that runs `mkdirs` can check `$?`.

Compile it, make two directories, then try three paths that cannot work: one under a regular file, one under a missing parent, and one in `/etc`, which a normal user may not write to:

```console
$ gcc -Wall -Wextra -o mkdirs mkdirs.c
$ ./mkdirs logs data
made logs
made data
$ ls -d logs data
data  logs
$ ./mkdirs logs
logs already exists
$ touch notes.txt
$ ./mkdirs notes.txt/old missing/deep /etc/top-level
mkdirs: notes.txt/old: Not a directory (errno 20)
mkdirs: missing/deep: No such file or directory (errno 2)
mkdirs: /etc/top-level: Permission denied (errno 13)
$ echo $?
1
```

Three paths, three different reasons, each one telling the user what to fix. That output came from glibc; with musl some texts may read a little differently, but the numbers are the same.

## Keeping errno intact

The demo copied `errno` into a local variable. A helper that reports an error has a further duty: its caller may still want to look at `errno` afterwards, so the helper must hand it back unchanged. Writing the message is itself a call that can fail. If standard error is closed, the write fails with `EBADF`, and that overwrites `errno`. The pattern is to save first and restore last:

```c
int saved = errno;
/* ... calls that may change errno ... */
errno = saved;
```

## Your turn

```c
int try_open(const char *path, int flags);
void print_error(const char *context);
```

`try_open` calls `open(path, flags, 0644)`.

- If `open` succeeds, close the descriptor and return `0`. A stale value left in `errno` by some earlier failure must not matter.
- If it fails, return the error number `open` left in `errno`, such as `ENOENT`. Read it right away, before any other call. (This "return the error number" style is what the `pthread_*` functions use.)
- Always pass the mode `0644`. When `flags` include `O_CREAT`, `open` gives a new file that mode (minus the umask). Without the third argument, the file gets whatever value happens to be left in a register or on the stack.

`print_error` is your own `perror`. It writes one line describing the current value of `errno` to standard error (descriptor `2`):

- `"<context>: <message>\n"`, where `<message>` is `strerror(errno)`, for example `config.txt: No such file or directory`.
- Just `"<message>\n"` if `context` is `NULL` or the empty string.
- When `print_error` returns, `errno` must have the value it had when it was called, even if writing to standard error failed.

The tests open an existing file, a missing one, a path through a regular file, a directory for reading and for writing, an exclusive create twice, a new file to check its mode, and an unreadable file. They describe several `errno` values with and without a context, check that `errno` is unchanged afterwards, and call `print_error` with standard error closed.

## Things to know

- The tests check that `try_open` leaves no descriptor open: close it on the success path.
- A directory opens fine with `O_RDONLY` (`try_open` returns `0`), but `O_WRONLY` fails with `EISDIR`.
- The tests set the umask to `0` before the `O_CREAT` test, so the new file must get exactly mode `0644`, `rw-r--r--`.
- The `EACCES` test makes a file with mode `0200` (write only) and expects reading to fail and writing to succeed. Root ignores file permissions, so that test is skipped when run as root.
- The `stderr` stream is unbuffered, so its messages reach descriptor `2` at once. You can write with `fprintf(stderr, ...)`, `dprintf(2, ...)` or `write(2, ...)`. If descriptor `2` is closed, any of them fails with `EBADF`, which changes `errno`.

## Summary

- A failing system call returns `-1` (or `NULL` for pointer results) and stores the reason in `errno`. Test the return value first, then read `errno`.
- `errno` is only meaningful right after a reported failure. Successful calls may leave it, or change it.
- Error numbers have names in `<errno.h>`. Compare against the names, never against message text, which differs between C libraries.
- `strerror` turns a number into a description, and `perror` prints one with your context. Error messages belong on standard error.
- Any call may overwrite `errno`: copy it right after the failure, and restore it if your caller still needs it.

Next, [Write It All](#/ex/write-all) handles calls that do only part of the job: a `read` or `write` that moves fewer bytes than you asked for, or is cut short by a signal.

## Useful man pages

`man 3 errno`, `man 3 strerror`, `man 3 perror`, `man 2 open`, `man 2 mkdir`, `man 3 fprintf`
