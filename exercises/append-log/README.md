# Append to a Log

Write the two functions behind every log file: one opens the log for appending, the other adds one line to it. Done right, many descriptors and even many processes can write to the same log at once, and no line overwrites another or gets split by someone else's.

## In this lesson

- The file offset: where the next `write` lands, and how two descriptors can overwrite each other
- Opening for appending with `O_APPEND`, and keeping what is already in the file
- Why `O_APPEND` is safe when "find the end, then write" is not
- One record, one `write`: keeping a line and its newline together
- Reporting your own errors the way system calls do

## The file offset

When you `open` a file, the kernel creates an **open file description** for it, and inside it keeps a **file offset**: the position where the next `read` or `write` happens. It starts at `0`. Each `read` or `write` begins at the offset and then moves it past the bytes it transferred. That is why the loops in the last lessons never had to say where to read next.

Two `open` calls on the same file give two descriptors with two separate offsets:

```flow
[fd 3] --> [offset 12] --> [notes.txt]
[fd 4] --> [offset 0] --> [notes.txt]
```

Say you write 12 bytes through fd 3. Its offset moves to 12, but fd 4's offset is still `0`. Now write 5 bytes through fd 4: they land at byte 0, on top of the first write. Neither call fails and nothing warns you. The first five bytes are simply gone. You will see exactly this in the demo.

## Opening for appending

```call
fd = open(path, flags, 0644)
fd: a new file descriptor, or `-1` with `errno` set
path: the log file
flags: how to open it, shown next
0644: permissions if the file is created
```

```call
flags = O_WRONLY | O_APPEND | O_CREAT
flags: single bits, combined with `|`
O_WRONLY: open for writing only
O_APPEND: every write goes to the end
O_CREAT: create the file if it is missing
```

Notice what is not there: `O_TRUNC`. A log keeps its history, so opening it must never empty it. Yesterday's lines stay, and today's go after them.

With `O_APPEND`, the offset you have no longer decides where a write goes. Right before **every** `write`, the kernel moves the offset to the current end of the file and writes there, as one step that no other writer can interrupt. "The current end" means the end at that moment, including whatever another descriptor or another process added a moment ago.

## Why not find the end yourself?

The next lesson shows `lseek`, which moves the offset by hand. You could open the log without `O_APPEND`, move to the end, and then write. But that is two system calls, and another process can run between them:

```flow
[A: end is at 100] --> [B: end is at 100] --> [B writes at 100] --> [A writes at 100]
```

Both processes saw the same end, so A writes over B's line. With `O_APPEND`, finding the end and writing are a single step inside the kernel, so this gap does not exist. That one property is what lets many programs share one log file safely. (It holds on local filesystems; network filesystems such as NFS may not keep it.)

## One line, one write

`O_APPEND` protects each `write` call, not each line. Suppose a writer sends a line's text and its newline with two calls, and another writer appends its own line in between. The log ends up like this:

```text
GET /index.htmlPOST /login

```

The first writer's newline arrived last and made an empty line. The fix is to build the whole record in memory first, text plus newline, and hand it to the kernel in one call:

```flow
[line text] --copy--> [text + '\n'] --one write()--> {end of the log}
```

```call
n = write(fd, rec, len)
n: bytes written, or `-1` with `errno` set
fd: a descriptor opened with `O_APPEND`
rec: the whole record, newline included
len: its length in bytes
```

Lines can be any length, so the buffer for the record cannot have a fixed size: allocate it for the length you need. It needs no `'\0'` at the end, since `write` takes a length, not a string. Stdio is no shortcut here: `fprintf` and `dprintf` do not promise a single `write`, and with a long line they may make several.

On a regular file, `write` returns fewer bytes than you asked for only when something goes wrong, such as a full disk. If it happens, write the rest with more calls, as in [Copy a File](#/ex/copy-file).

## Demo: two descriptors, one file

This program opens the same file twice and writes one line through each descriptor. Pass `append` as a second argument to add `O_APPEND` to the flags, and compare the results.

```c overlap.c
/* overlap.c: write one line through each of two
 * descriptors on the same file. */
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

static int put(int fd, const char *text) {
    if (write(fd, text, strlen(text)) == -1) {
        perror("overlap: write");
        return -1;
    }
    return 0;
}

int main(int argc, char *argv[]) {
    if (argc < 2) {
        fprintf(stderr, "usage: overlap FILE [append]\n");
        return 2;
    }
    int flags = O_WRONLY | O_CREAT;
    if (argc > 2 && strcmp(argv[2], "append") == 0)
        flags |= O_APPEND;

    int a = open(argv[1], flags, 0644);
    int b = open(argv[1], flags, 0644);
    if (a == -1 || b == -1) {
        perror("overlap: open");
        return 1;
    }
    printf("descriptors %d and %d\n", a, b);

    int bad = put(a, "alpha alpha\n") == -1;
    bad |= put(b, "beta\n") == -1;
    close(a);
    close(b);
    return bad;
}
```

1. `put` sends a whole string with one `write`. Each string here already ends in its newline, so every line goes out in a single call.
2. The flags start as `O_WRONLY | O_CREAT`, without `O_TRUNC`, so an existing file keeps its contents. The `|=` adds the `O_APPEND` bit only when you ask for it.
3. The two `open` calls on the same path create two open file descriptions, each with its own offset at `0`. They get descriptors `3` and `4`, the lowest free numbers. If an `open` fails, the program just exits, and the kernel closes whatever it had open.
4. The first `write` goes through `a`, the second through `b`. Without `O_APPEND`, `b` still writes at offset `0`. With it, the kernel moves each write to the end first.

Compile it and run it both ways, then once with a directory that does not exist:

```console
$ gcc -Wall -Wextra -o overlap overlap.c
$ ./overlap plain.txt
descriptors 3 and 4
$ cat plain.txt
beta
 alpha
$ ./overlap app.txt append
descriptors 3 and 4
$ ./overlap app.txt append
descriptors 3 and 4
$ cat app.txt
alpha alpha
beta
alpha alpha
beta
$ ./overlap no/such/dir/x.log append
overlap: open: No such file or directory
```

Without `O_APPEND`, `"beta\n"` landed on the first five bytes of `"alpha alpha\n"`. With it, both lines survive, and the second run added two more lines after the first two instead of starting over. `O_CREAT` creates a file, but never the directories above it, so the last run fails with `ENOENT`.

## Errors of your own

Your own functions can report errors the way system calls do: set `errno` to a code from `<errno.h>` and return `-1`. `EINVAL`, "invalid argument", fits a caller who passed something your function refuses. The caller then handles your failure with the same `errno` check or `perror` it already uses for `open` and `write`.

```c
if (input_is_bad) {
    errno = EINVAL;
    return -1;
}
```

Check the input before you write anything, so a call that fails leaves the file as it was.

## Your turn

```c
int open_log(const char *path);
int log_line(int fd, const char *line);
```

`open_log` opens `path` for writing in append mode (`O_APPEND`). It creates the file if it does not exist, with permissions `0644`, and keeps the existing contents if it does. It returns the new file descriptor, or `-1` with `errno` set by `open`.

`log_line` appends `line` followed by a `'\n'` to the log open on `fd`:

- Write the line and its newline with **one** `write` call (build `"line\n"` in a buffer first), so another writer can never land between the two. Lines can be of any length, so do not use a fixed-size buffer. Do not use `dprintf` or `fprintf`: with a long line they may make several writes.
- If that `write` writes fewer bytes than you asked for, write the rest with more calls.
- If `line` itself contains a `'\n'`, write nothing, set `errno` to `EINVAL` and return `-1`. One call, one line.
- Do not close `fd`: the caller keeps using it.
- Return `0` on success, `-1` on failure with `errno` set by the call that failed.

The tests check the new log's mode and open flags, append to new and existing logs, log an empty line and a 10,000-character line, count the `write` calls for a 5,000-character line, mix lines from two descriptors and from 4 processes writing 50 lines each, and check `EINVAL`, `ENOENT` for a missing directory and `EBADF` for a read-only descriptor.

## Things to know

- The tests set the umask to `0`, so the new log gets exactly the mode you pass: use `0644`.
- A file or a pipe cannot show how many `write` calls produced its bytes, but a datagram socket can: it keeps the data of each `write` as a separate message. The tests use one to check that `log_line` makes exactly one call, so do not assume `fd` is a regular file.
- Writing to a descriptor that was opened read-only fails with `EBADF`, even though the descriptor itself is valid. Pass that error on with `errno` as `write` set it.
- A missing directory in `path` makes `open` fail with `ENOENT`. Just return `-1`; `errno` is already right.

## Summary

- Each open file description has its own file offset. Two `open` calls on one file give two offsets, and without `O_APPEND` their writes overwrite each other.
- Open a log with `O_WRONLY | O_APPEND | O_CREAT` and a mode, and without `O_TRUNC`, so old lines stay.
- With `O_APPEND`, the kernel moves to the end and writes as one step before every `write`. Finding the end yourself first leaves a gap another writer can use.
- `O_APPEND` protects one `write` call, so send each record, newline included, in one call.
- Your own functions can fail like system calls: set `errno` and return `-1`.

Next, [Fixed-Size Records](#/ex/file-offsets) moves the offset yourself with `lseek` to reach any record in a file.

## Useful man pages

`man 2 open` (see `O_APPEND`), `man 2 write`, `man 2 close`, `man 3 errno`
