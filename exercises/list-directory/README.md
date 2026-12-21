# List a Directory

Write `list_directory`, the core of `ls`: read the entries of a directory with `opendir` and `readdir`, and hand them back as a sorted array of names. In [File Info](#/ex/file-info) you asked the kernel about one path; now you ask a directory which paths it holds.

## In this lesson

- What a directory really stores: names paired with inode numbers
- Opening a directory with `opendir`, and why plain `read` will not do
- Reading one entry at a time with `readdir`, and telling the end from an error
- Closing with `closedir`, and the descriptor you leak if you forget
- Sorting the names with `qsort`

## A directory is a list of names

In File Info you saw that a directory holds entries, each pairing a name with an inode number. The inode keeps the facts `stat` reports; the name lives only here, in the directory. Its contents are not bytes you wrote, and you never write them directly: the kernel adds and removes entries when files are created, linked and removed.

```flow
[directory `box`] --notes.txt--> [inode 3152083]
[directory `box`] --photos--> [inode 3152079]
[directory `box`] --..--> [parent's inode]
```

Every directory also has two entries you did not create: `.` points to the directory itself, and `..` points to its parent, which is why `cd ..` takes you up one level. Names that start with a dot, like `.secret`, are "hidden" only by convention: `ls` and the shell skip them, but the kernel lists them like any other name.

## Opening a directory

You saw in [Copy a File](#/ex/copy-file) that `read` on a directory fails with `EISDIR`. The kernel does not let you parse a directory's raw format, because every filesystem stores it differently. Instead the C library gives you a small directory API in `<dirent.h>`.

```call
dir = opendir(path)
dir: a `DIR *` handle, or `NULL` with `errno` set
path: the directory to list, absolute or relative
```

A `DIR *` plays the role a `FILE *` plays for `fopen`: you never look inside it, you just pass it to the other calls. Underneath, `opendir` opens the path with a real file descriptor (`dirfd(dir)` shows it) and the `O_DIRECTORY` flag. So a missing path fails with `ENOENT`, and a path that exists but is not a directory fails right away with `ENOTDIR`.

## Reading the entries

```call
ent = readdir(dir)
ent: the next entry, or `NULL`
dir: the handle from `opendir`
```

Each call returns a pointer to a `struct dirent` describing one entry. Linux gives you three useful fields: `d_name`, the name; `d_ino`, the inode number; and `d_type`, a hint like `DT_DIR` or `DT_REG` (some filesystems only say `DT_UNKNOWN`, and then you have to `lstat` the name). For listing names, `d_name` is all you need.

`readdir` does not make a system call every time. It asks the kernel for a whole batch of entries at once (the `getdents` system call) and hands them out one by one:

```flow
{kernel} --getdents()--> [buffer inside DIR] --readdir()--> [your loop]
```

Two consequences follow. First, the `struct dirent` you get back lives inside that buffer. The next `readdir` may overwrite it, and `closedir` frees it, so copy the name if you want to keep it. Second, the entries come out in the order the filesystem keeps them, which usually looks random. That is why `ls` sorts.

`readdir` returns `NULL` in two cases: you reached the end, or something went wrong. The only way to tell them apart is `errno`. Set `errno = 0` before each call. If the result is `NULL` and `errno` is still `0`, it was the end.

## Closing the directory

```call
r = closedir(dir)
r: `0`, or `-1` with `errno` set
dir: the handle; do not use it again
```

`closedir` closes the descriptor and frees the buffer. Forget it and you leak one descriptor per directory. A process may only have so many open at once (`ulimit -n`), and after that every `open` and `opendir` fails with `EMFILE`.

## Demo: the raw contents of a directory

This program prints every entry of a directory exactly as `readdir` returns it, with a type letter and the inode number. It does not skip, copy or sort anything.

```c rawls.c
/* rawls.c: print a directory's entries in the order
 * the kernel returns them, with type and inode number. */
#include <dirent.h>
#include <errno.h>
#include <stdio.h>

static char type_letter(unsigned char t) {
    switch (t) {
    case DT_REG: return 'f';
    case DT_DIR: return 'd';
    case DT_LNK: return 'l';
    case DT_UNKNOWN: return '?';
    default: return 'o';
    }
}

int main(int argc, char *argv[]) {
    const char *path = argc > 1 ? argv[1] : ".";
    DIR *dir = opendir(path);
    if (dir == NULL) {
        perror(path);
        return 1;
    }
    int count = 0, failed = 0;
    for (;;) {
        errno = 0;
        struct dirent *ent = readdir(dir);
        if (ent == NULL) {
            if (errno != 0) {
                perror("readdir");
                failed = 1;
            }
            break;
        }
        printf("%c %8lu %s\n", type_letter(ent->d_type),
               (unsigned long)ent->d_ino, ent->d_name);
        count++;
    }
    closedir(dir);
    printf("%d entries\n", count);
    return failed;
}
```

1. `type_letter` turns the `d_type` hint into one character, a little like the first column of `ls -l`. `?` means the filesystem did not say.
2. `opendir` either gives a handle or `NULL`. On `NULL`, `perror` prints the reason from `errno`, and the program stops before touching `dir`.
3. The loop clears `errno`, then calls `readdir`. A `NULL` result with `errno` still `0` is the normal way out; anything else is a real error.
4. The `printf` uses `ent` right away, before the next `readdir` can reuse its memory. Nothing keeps the pointer.
5. `closedir` runs on the way out, after the loop, whether it ended normally or not.

Build it, make a small directory with a file, a hidden file, a subdirectory and a symbolic link, and list it:

```console
$ gcc -Wall -Wextra -o rawls rawls.c
$ mkdir box box/photos
$ touch box/notes.txt box/.secret
$ ln -s notes.txt box/latest
$ ./rawls box
d  3152078 .
d  3151471 ..
l  3152085 latest
f  3152084 .secret
f  3152083 notes.txt
d  3152079 photos
6 entries
$ ./rawls box/photos
d  3152079 .
d  3152078 ..
2 entries
$ ./rawls nowhere
nowhere: No such file or directory
$ ./rawls box/notes.txt
box/notes.txt: Not a directory
```

Look at the inode numbers. The `photos` entry in `box` and the `.` entry inside `photos` share a number: they are two names for the same directory. The `..` inside `photos` matches the `.` of `box`. Notice too that `.` and `..` are listed, `.secret` is not hidden, `photos` is just one more name (the program never looks inside it), and the order is not alphabetical. Your inode numbers and order will differ.

## Sorting the names

Once the names are copied into an array of `char *`, the C library's `qsort` can sort them in place:

```call
qsort(list, count, sizeof *list, cmp)
list: the array to sort
count: how many elements
sizeof *list: the size of one element
cmp: your comparison function
```

`qsort` does not know what your elements are. It calls `cmp` with pointers to two elements and expects a negative number, `0` or a positive number, like `strcmp`. Your elements are `char *`, so each argument is really a `char *const *`. Dereference it once to get the string:

```c
static int cmp(const void *a, const void *b) {
    return strcmp(*(char *const *)a,
                  *(char *const *)b);
}
```

A common mistake is to pass `a` and `b` straight to `strcmp`. That compares the bytes of the pointers, not the names.

## Your turn

```c
int list_directory(const char *path, char ***names);
void free_names(char **names);
```

- Open the directory with `opendir`, read every entry with `readdir`, and close it with `closedir`.
- Skip the `.` and `..` entries. Keep everything else, hidden files (names starting with `.`) included. Do not descend into subdirectories: a subdirectory, like a symbolic link, is just one more name.
- Copy each name (`strdup`) into a `malloc`'d array of `char *` that you grow as needed. End the array with a `NULL` pointer.
- Sort the names in `strcmp` order (`qsort` does it), store the array in `*names` and return the number of names. An empty directory gives `0` and an array holding only `NULL`.
- On failure return `-1` with `errno` set by the call that failed (`ENOENT` for a missing directory, `ENOTDIR` for a regular file), and leave `*names` unchanged.
- Free everything you allocated and close the directory on every path, the error paths included. The tests call `list_directory` many times with a low limit on open descriptors.
- `free_names` frees every string, then the array. It does nothing for `NULL`.

The tests list empty, small and 300-entry directories, hidden files, a subdirectory and a dangling symbolic link; they check byte-order sorting, `ENOENT` and `ENOTDIR`, that the names survive another directory being read, and that 100 calls in a row work with only 32 descriptors allowed.

## Things to know

- `strcmp` compares bytes, so `"10"` comes before `"9"`, and `"Zebra"` before `"apple"` (upper case letters, and `_`, sort before lower case).
- Keep room for the final `NULL` when you grow the array: with room for `cap` pointers, you can store at most `cap - 1` names. `realloc` can fail too; keep the old pointer until it succeeds, so you can still free it.
- Build the array in a local variable and assign `*names` only after everything has succeeded. Then an error path leaves the caller's pointer as it was.
- Before calling you, the tests fill heap memory with junk and free it again, so a missing `NULL` at the end shows up as garbage instead of passing by luck.
- If you free on an error path, save `errno` first, as in [Copy a File](#/ex/copy-file): `closedir` and `free` must not hide the reason.

## Summary

- A directory holds (name, inode number) pairs. Every directory has `.` and `..`, and hidden files are only a naming convention.
- `opendir` returns a `DIR *` that holds a file descriptor; it fails with `ENOENT` or `ENOTDIR`. `read` on a directory does not work.
- `readdir` returns one `struct dirent` per call, in no useful order. `d_name` is the name; copy it, because the next call or `closedir` reuses the memory.
- `readdir` returns `NULL` at the end and on error: clear `errno` before each call to tell them apart.
- `closedir` gives the descriptor back. Skip it and you eventually hit `EMFILE`.
- `qsort` sorts the array; its comparator gets pointers to the elements.

Next, [Make Directories](#/ex/make-directories) stops reading directories and starts creating them, one path component at a time.

## Useful man pages

`man 3 opendir`, `man 3 readdir`, `man 3 closedir`, `man 3 dirfd`, `man 3 qsort`, `man 3 strdup`, `man 2 getdents`
