# File Info

Write `file_info`, the heart of `ls -l` and `stat`: ask the kernel what kind of file a path is, how big it is, who may use it and how many names it has.

## In this lesson

- What the file system really stores: inodes, and names that point to them
- `stat`, `fstat` and the `struct stat` the kernel fills in
- Reading `st_mode`: the file type and the 12 permission bits
- Symbolic links, and why `lstat` exists
- What the calls report when a path or descriptor is bad

## What the file system stores

So far you have moved bytes in and out of files. This unit looks at the file system itself: how files are described, listed, linked and removed.

Everything the kernel knows about a file, except its name, lives in a record called an **inode**: the file's type, its permission bits, its owner, its size, its timestamps, and where its data blocks are on the disk. Each inode has a number, unique within its file system.

The name lives somewhere else, in a directory. A directory is a file too, and what it holds is a list of entries, each pairing a name with an inode number:

```flow
[name `notes.txt`] --directory entry--> {inode 3151700} --block list--> [the file's data]
[name `backup.txt`] --directory entry--> {inode 3151700}
```

Each entry is called a **link**, or a hard link. A file can have several of them, in the same directory or in different ones, and every name is equally the file: none is the original. `link("a", "b")` gives the file behind `a` a second name `b`, and the inode keeps a count of its names. Removing a name only lowers that count. The kernel frees the file's data when the count reaches zero and no process still has the file open.

## Asking for the facts: stat

`stat` copies the facts from a file's inode into a structure you provide:

```call
r = stat(path, &st)
r: `0` on success, `-1` with `errno` set
path: the file to describe
&st: a `struct stat` for the kernel to fill in
```

You declare the `struct stat` and pass its address; the kernel finds the inode and copies the fields. The ones this lesson uses:

- `st_mode`: the file type and the permission bits, packed into one number
- `st_size`: the size in bytes
- `st_nlink`: how many names (hard links) the file has
- `st_ino` and `st_dev`: the inode number and the file system it lives on

There are more: the owner and group (`st_uid`, `st_gid`) and three timestamps. `st_atime` changes when the data is read (many systems update it only now and then, to save disk writes), `st_mtime` when the data is written, and `st_ctime` when the inode itself changes, for example after a `chmod`. The `c` stands for change, not creation: `struct stat` has no creation time.

When the file is already open, you do not need its name. `fstat` reads the same inode through the descriptor:

```call
r = fstat(fd, &st)
r: `0` on success, `-1` with `errno` set
fd: a descriptor that is already open
&st: the same `struct stat`, filled the same way
```

## Reading st_mode

`st_mode` holds two things. The high bits say what kind of file this is. The low 12 bits are the permissions:

```flow
[`st_mode`] --`S_ISDIR()` and friends--> [file type]
[`st_mode`] --`& 07777`--> [permission bits]
```

The 12 permission bits, in octal, are:

- the last three digits: read, write and execute (4, 2, 1) for the owner, the group and everyone else, as in `0644` or `0755`
- the digit before them: set-user-ID (`04000`), set-group-ID (`02000`) and the sticky bit (`01000`). `/tmp` has mode `01777`: anyone may create files there, but the sticky bit lets only a file's owner (or the directory's owner) delete or rename it.

So a regular file with permissions `0640` has an `st_mode` of `0100640`: the `0100000` part says "regular file". That is why you never compare `st_mode` with a plain number such as `0640`. Mask it with `& 07777` to keep only the permissions.

For the type, `<sys/stat.h>` has macros that mask and compare for you:

- `S_ISREG(m)`: a regular file
- `S_ISDIR(m)`: a directory
- `S_ISLNK(m)`: a symbolic link
- `S_ISFIFO(m)`: a named pipe (FIFO)
- `S_ISCHR(m)`, `S_ISBLK(m)`, `S_ISSOCK(m)`: character devices such as `/dev/null`, block devices such as disks, and sockets

## Symbolic links and lstat

A hard link is a directory entry. A **symbolic link** is different: it is a small file of its own, with its own inode, whose content is a path. `ln -s list.txt shortcut` makes a file `shortcut` that contains the text `list.txt`.

Most calls follow a symbolic link without telling you: `open("shortcut", ...)` opens `list.txt`. `stat` does the same, so it describes the target. To see the link itself, use `lstat`:

```call
r = lstat(path, &st)
r: `0` on success, `-1` with `errno` set
path: if this is a symbolic link, describe the link
&st: filled with the link's own facts
```

For anything that is not a symbolic link, `lstat` and `stat` give the same answer. For a link, `lstat` reports the type `S_IFLNK` (so `S_ISLNK` is true), and an `st_size` equal to the length of the path stored inside it, not the size of the target.

A link can point at something that does not exist, because nothing checks the path when the link is made or when the target is later removed. Such a **dangling** link makes `stat` fail with `ENOENT`, while `lstat` still succeeds and describes the link.

## Demo: two names, one file?

This program takes two paths and tells you whether they lead to the same file. It prints each path's inode number and link count, and notes when the path itself is a symbolic link.

```c samefile.c
/* samefile.c: do two paths name the same file? */
#include <stdio.h>
#include <sys/stat.h>

static int look(const char *path, struct stat *st) {
    struct stat ln;

    if (lstat(path, &ln) == -1 || stat(path, st) == -1) {
        perror(path);
        return -1;
    }
    printf("%-14s inode %lu, %lu name(s)%s\n", path,
           (unsigned long)st->st_ino,
           (unsigned long)st->st_nlink,
           S_ISLNK(ln.st_mode) ? ", via a symlink" : "");
    return 0;
}

int main(int argc, char *argv[]) {
    struct stat a, b;

    if (argc != 3) {
        fprintf(stderr, "usage: %s path1 path2\n", argv[0]);
        return 2;
    }
    if (look(argv[1], &a) == -1 || look(argv[2], &b) == -1)
        return 1;
    if (a.st_dev == b.st_dev && a.st_ino == b.st_ino)
        puts("same file");
    else
        puts("different files");
    return 0;
}
```

1. `look` calls `lstat` first, into its own `struct stat ln`, only to ask whether the path is a symbolic link. Then it calls `stat` into the caller's structure, which follows the link to the real file.
2. Both calls return `-1` on failure, and `perror(path)` prints the path with the reason for the current `errno`.
3. `st_ino` and `st_nlink` have types that vary between systems, so the program casts them to `unsigned long` to match `%lu`.
4. Inode numbers are only unique within one file system, so the test for "same file" compares `st_dev` as well as `st_ino`.

Compile it, make a file with a second name, a symbolic link and a copy, and compare them. `ls -i` prints inode numbers too, so you can check the first answer:

```console
$ gcc -Wall -Wextra -o samefile samefile.c
$ echo 'milk, eggs' > list.txt
$ ln list.txt groceries.txt
$ ln -s list.txt shortcut
$ ./samefile list.txt groceries.txt
list.txt       inode 3151700, 2 name(s)
groceries.txt  inode 3151700, 2 name(s)
same file
$ ls -i list.txt groceries.txt
3151700 groceries.txt  3151700 list.txt
$ ./samefile shortcut list.txt
shortcut       inode 3151700, 2 name(s), via a symlink
list.txt       inode 3151700, 2 name(s)
same file
$ cp list.txt copy.txt
$ ./samefile list.txt copy.txt
list.txt       inode 3151700, 2 name(s)
copy.txt       inode 3151702, 1 name(s)
different files
$ ./samefile list.txt gone.txt
list.txt       inode 3151700, 2 name(s)
gone.txt: No such file or directory
```

Your inode numbers will differ. `ln` raised the count to 2 on both names, because they are one inode. The symbolic link did not: it is a separate file, and `stat` looked through it. The copy got a fresh inode.

## When the call fails

The kernel fills `struct stat` only when the call succeeds. On failure it returns `-1`, sets `errno`, and leaves your structure as it was: if you never set it, it still holds garbage. Copy fields out of it only after checking the result. The errors you will meet most:

- `ENOENT`: no file by that name, or a symbolic link whose target is gone (with `stat`)
- `ENOTDIR`: a path used something that is not a directory as one, as in `notes.txt/inside`
- `EBADF`: `fstat` got a descriptor that is not open

## Your turn

```c
enum file_kind { KIND_REGULAR, KIND_DIRECTORY, KIND_SYMLINK, KIND_FIFO, KIND_OTHER };

struct file_info {
    enum file_kind kind;
    long long size;            /* st_size */
    unsigned int permissions;  /* st_mode & 07777 */
    unsigned long links;       /* st_nlink */
};

int file_info(const char *path, int follow_links, struct file_info *info);
int file_info_fd(int fd, struct file_info *info);
```

- `file_info` describes the file at `path`. If `follow_links` is nonzero, use `stat`, which follows symbolic links to the file they point to. If it is zero, use `lstat`, which describes the link itself.
- `file_info_fd` describes the file already open on `fd`, using `fstat`.
- Fill in all four fields from the `struct stat` the kernel gives you:
  - `kind`: test `st_mode` with `S_ISREG`, `S_ISDIR`, `S_ISLNK` and `S_ISFIFO`; everything else (devices like `/dev/null`, sockets) is `KIND_OTHER`.
  - `size`: `st_size`.
  - `permissions`: only the 12 permission bits of `st_mode`, `st_mode & 07777`: read, write and execute for owner, group and others, plus the set-user-ID, set-group-ID and sticky bits. A file with mode `0640` gives `0640`; a directory like `/tmp` gives `01777`.
  - `links`: `st_nlink`.
- Return `0` on success. On failure return `-1` with `errno` set by the call that failed (`ENOENT`, `ENOTDIR`, `EBADF`...), and leave `*info` untouched.

The tests describe regular files, directories (by path and by descriptor), hard links, a FIFO and `/dev/null`, a sparse file through its descriptor, follow and do not follow symbolic links (a dangling one too), check the permission bits including the sticky bit, and check `ENOENT`, `ENOTDIR` and `EBADF` with the struct left alone.

## Things to know

- Call `stat`, `lstat` or `fstat` into a local `struct stat`, and fill `*info` only after the call succeeded. That is how `*info` stays untouched on failure.
- Use the `S_IS*` macros for the type and `& 07777` for the permissions; never compare `st_mode` with a plain number.
- `st_size` counts holes: write one byte at offset 1 MiB and the size is 1 MiB + 1, even though almost no disk space is used.

## Summary

- An inode holds everything about a file except its name. Directory entries (hard links) map names to inode numbers, and `st_nlink` counts them.
- `stat` fills a `struct stat` from a path, `fstat` from an open descriptor. Both return `0` or `-1` with `errno` set, and fill nothing on failure.
- `st_mode` packs the file type (test it with `S_ISREG`, `S_ISDIR` and friends) and 12 permission bits (`st_mode & 07777`).
- `stat` follows symbolic links; `lstat` describes the link itself. A dangling link fails with `stat` and succeeds with `lstat`.
- Two paths name the same file when both `st_dev` and `st_ino` match.

Next, [List a Directory](#/ex/list-directory) reads the name-to-inode entries of a directory one by one.

## Useful man pages

`man 2 stat`, `man 2 lstat`, `man 2 fstat`, `man 7 inode`, `man 7 symlink`, `man 2 link`
