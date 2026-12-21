# Make Directories

Write `make_directories`, your own `mkdir -p`: create a directory and every missing directory above it, one `mkdir` call per path component.

## In this lesson

- What `mkdir` does inside the filesystem, and why it makes only one directory
- The mode of a new directory, and how the umask trims it
- How the kernel walks a path one component at a time
- What `EEXIST` does and does not tell you, and how `stat` fills the gap

## Making one directory

The last lesson showed that a directory is a file full of entries, each pairing a name with an inode number. Making a directory changes two things. The kernel creates a new, empty directory with its own inode, holding just `.` (itself) and `..` (its parent). Then it adds an entry with the new name to the parent.

```flow
[your program] --mkdir("docs/drafts")--> {kernel}
{kernel} --adds the name `drafts`--> [directory `docs`]
{kernel} --creates, with `.` and `..`--> [new directory `drafts`]
```

```call
r = mkdir(path, mode)
r: `0` if the directory was made; `-1` with `errno` set
path: the new directory; its parent must exist
mode: its permission bits, before the umask
```

`mkdir` makes exactly one directory, the last component of `path`. Everything before it must already exist. If `docs` is missing, `mkdir("docs/drafts")` does not create it for you: it fails with `ENOENT`. And if the name is already taken, by a directory, a file or a symbolic link, it fails with `EEXIST`. You cannot make a directory with `open` and `O_CREAT`; it takes `mkdir`.

## The mode and the umask

The permission bits mean something different on a directory. `r` lets you list the names in it, `w` lets you add and remove entries (together with `x`), and `x` lets you pass through it to reach what is inside. A directory without `x` is nearly useless, which is why directories usually get `0755` or `0700`, not the `0644` of a file.

The mode you pass is not the final word. Every process carries a **umask**: a set of permission bits that are cleared from every file and directory it creates. The kernel stores `mode & ~umask`. With the common umask `022`, a request for `0777` works out like this:

```
mode      0777    111 111 111
umask     0022    000 010 010
~umask            111 101 101
mode & ~umask     111 101 101   = 0755
```

The umask only takes bits away; it never adds any.

```call
old = umask(mask)
old: the umask that was in force before; it never fails
mask: the new umask: bits to clear from every new mode
```

The umask belongs to the process. A child inherits it, which is how the shell's `umask` command reaches the programs you start, but changing it in one process does not affect any other. It applies only at the moment of creation: changing it later leaves existing directories alone. Use `chmod` for those. There is no call that only reads the umask, so programs set it and then set it back.

## How the kernel follows a path

The kernel never looks up a path in one step. It starts at `/` for an absolute path or at the current directory for a relative one, and looks up one component at a time:

```flow
[current directory] --`a`--> [`a`] --`b`--> [`a/b`] --`c`--> {`a/b/c`}
```

Every component before the last must exist and be a directory, or a symbolic link to one, which the kernel follows, and you need `x` permission on each one to pass through it (`EACCES` otherwise). A missing component gives `ENOENT`. A component that is a regular file gives `ENOTDIR`, because a file has no entries to look in. Empty components are skipped, so `"a//b"` names the same thing as `"a/b"`, and a trailing slash only adds the demand that the last component be a directory.

For `mkdir`, the last component is the one to create and all the others must already be there. So to create `a/b/c` from nothing, you need three calls: `a`, then `a/b`, then `a/b/c`.

## Demo: making directories with a chosen mode

This program takes a mode in octal and some names. It prints the umask, creates each directory with one `mkdir` call, and reads back the mode the directory really got.

```c mkmode.c
/* mkmode.c: make directories, show the mode they got. */
#include <stdio.h>
#include <stdlib.h>
#include <sys/stat.h>

int main(int argc, char *argv[]) {
    if (argc < 3) {
        fprintf(stderr, "usage: mkmode MODE NAME...\n");
        return 2;
    }
    mode_t mode = strtol(argv[1], NULL, 8);

    mode_t mask = umask(0);   /* read the umask ... */
    umask(mask);              /* ... and put it back */
    printf("asked for %04o, umask %04o\n",
           (unsigned)mode, (unsigned)mask);

    int status = 0;
    for (int i = 2; i < argc; i++) {
        struct stat st;

        if (mkdir(argv[i], mode) == -1) {
            perror(argv[i]);
            status = 1;
            continue;
        }
        if (stat(argv[i], &st) == 0)
            printf("%s: created, mode %04o\n", argv[i],
                   (unsigned)(st.st_mode & 07777));
    }
    return status;
}
```

1. `strtol` with base `8` reads the mode as octal, so `777` on the command line means `0777`. In C source you need the leading `0` yourself.
2. `umask(0)` sets a new umask and returns the old one. The next line puts the old one back, so the program reads the umask without changing it.
3. Each name gets exactly one `mkdir`. On failure, `perror` prints the name and the reason from `errno`, and the loop goes on with the next name.
4. `stat` reads the new directory's inode. `st_mode` also holds the file type, and `& 07777` keeps only the permission bits.

Compile it and try it with the usual umask, then with a stricter one in a subshell:

```console
$ gcc -Wall -Wextra -o mkmode mkmode.c
$ umask 022
$ ./mkmode 777 photos music
asked for 0777, umask 0022
photos: created, mode 0755
music: created, mode 0755
$ ./mkmode 700 private
asked for 0700, umask 0022
private: created, mode 0700
$ (umask 077; ./mkmode 777 vault)
asked for 0777, umask 0077
vault: created, mode 0700
$ stat -c "%A %n" photos private vault
drwxr-xr-x photos
drwx------ private
drwx------ vault
$ ./mkmode 755 photos
asked for 0755, umask 0022
photos: File exists
$ ./mkmode 755 trips/2024
asked for 0755, umask 0022
trips/2024: No such file or directory
$ echo hello > notes.txt
$ ./mkmode 755 notes.txt/old
asked for 0755, umask 0022
notes.txt/old: Not a directory
```

`private` kept `0700` because the bits the umask clears were already off. The three failures are the three from the sections above: `EEXIST` for a taken name, `ENOENT` for a missing parent, `ENOTDIR` for a file in the middle of the path. The message texts come from glibc; another C library may word them differently, but the `errno` values are the same.

## When the name is already taken

`EEXIST` only says that the name is in use. It does not say by what. `mkdir` does not follow a symbolic link in the last component, so a link to a directory, a link to nothing, and a plain file all give the same `EEXIST`. To find out what is there, look it up:

```call
r = stat(path, &st)
r: `0`, or `-1` with `errno` set
path: the name to look up; symbolic links are followed
st: filled in; `S_ISDIR(st.st_mode)` tests for a directory
```

Because `stat` follows links, a link to a directory counts as a directory, which is what `mkdir -p` wants. A trailing slash changes the error, not the answer: if `notes.txt` is a file, `mkdir("notes.txt/")` still fails with `EEXIST`, but `stat("notes.txt/", &st)` fails with `ENOTDIR`.

Why not call `stat` first and only call `mkdir` when nothing is there? Because another process can create the directory between your two calls, and then your `mkdir` fails anyway. Calling `mkdir` first and handling `EEXIST` has no such gap.

## Your turn

```c
int make_directories(const char *path, mode_t mode);
```

- Walk `path` from left to right and call `mkdir` on each prefix that ends at a `/`, then on the whole path. For `"a/b/c"` that is `mkdir("a")`, `mkdir("a/b")`, `mkdir("a/b/c")`.
- A prefix that already exists as a directory is fine: `mkdir` fails with `EEXIST` and you move on. A symbolic link to a directory counts as a directory.
- Repeated slashes (`"x//y"`), a trailing slash (`"x/y/"`) and absolute paths (`"/tmp/x"`) must work.
- Create each new directory with `mode`; the kernel applies the umask. Do not change directories that already exist.
- Return `0` on success, also when the whole path already is a directory.
- On failure return `-1` with `errno` set:
  - `EEXIST` if `path` itself exists but is not a directory. A trailing slash does not change that: for `"notes.txt/"`, `stat` fails with `ENOTDIR`, but the answer is still `EEXIST`;
  - `ENOTDIR` if a component in the middle is not a directory (as in `"notes.txt/sub"`);
  - `ENOENT` if `path` is empty;
  - otherwise the error of the first `mkdir` that failed for a reason other than `EEXIST` (for example `EACCES` when you may not write to a parent). Stop there: do not try the remaining components.
- `path` is `const`: copy it (`strdup`) if you want to cut it at each `/`, and free the copy on every path.

The tests create one directory and a deep chain, rerun on paths that partly or fully exist (including `"."` and `"/"`), and use repeated and trailing slashes, an absolute path and a symbolic link to a directory. They check the modes under umasks `0` and `027`, and that `EEXIST`, `ENOTDIR`, `EACCES` (from a read-only parent) and `ENOENT` come back correctly.

## Things to know

- You do not have to check the middle components yourself. If `"notes.txt"` is a file, `mkdir("notes.txt")` says `EEXIST`, and the next call, `mkdir("notes.txt/sub")`, fails with `ENOTDIR` on its own.
- For an absolute path, the part before the first `/` is empty. `mkdir("")` fails with `ENOENT`, so start looking for slashes after the first character.
- Pass `mode` to `mkdir` unchanged and let the kernel apply the umask. The tests set the umask themselves and compare exact modes, so do not `chmod` afterward.
- Directories created before a failure stay where they are; you do not have to remove them.
- `free` should not change `errno`, but older C libraries do not promise that. Saving `errno` before you free the copy and restoring it after is the safe habit.

## Summary

- A directory is a file of name and inode entries. `mkdir` adds one entry to the parent and creates one new directory, with `.` and `..`.
- `mkdir` makes only the last component: a missing parent gives `ENOENT`, a file in the middle `ENOTDIR`, and a taken name `EEXIST`.
- A new directory gets `mode & ~umask`. The umask is per process, inherited by children, and only used at creation time.
- `EEXIST` does not say what holds the name. `stat` follows symbolic links, and `S_ISDIR` tells you whether it is a directory.
- Calling `mkdir` and handling `EEXIST` avoids the race of checking first.

Next, [Remove a Tree](#/ex/remove-tree) does the opposite: it deletes a directory and everything inside it.

## Useful man pages

`man 2 mkdir`, `man 2 stat`, `man 2 umask`, `man 7 path_resolution`, `man 1 mkdir`
