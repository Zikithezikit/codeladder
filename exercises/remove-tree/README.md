# Remove a Tree

Write `remove_tree`, your own `rm -r`: delete a directory and everything in it, without ever following a symbolic link out of the tree. It puts `lstat` from [File Info](#/ex/file-info) and `readdir` from [List a Directory](#/ex/list-directory) together with two new calls that take names away.

## In this lesson

- `unlink`: removing a name, and when the file's data really goes away
- `rmdir`: removing a directory, which only works when it is empty
- Why a tree has to be removed from the bottom up
- `lstat` versus `stat`, and why following a symbolic link here is dangerous
- Walking a tree with recursion: one open directory per level, one new path per child
- Stopping at the first error without leaking anything

## Removing a name: unlink

In [File Info](#/ex/file-info) you saw that a directory entry is only a name pointing at an inode, and that one file can have several names. There is no system call that deletes a file. There is one that deletes a name:

```call
r = unlink(path)
r: `0`, or `-1` with `errno` set
path: the name to remove
```

`unlink` takes the entry out of its directory and lowers the inode's link count by one. The kernel frees the inode and its data only when the count reaches zero and no process still has the file open:

```flow
[entry `a.txt`] --unlink()--> {link count - 1} --0, and not open--> [data freed]
```

A program holding a descriptor can keep reading a file whose last name is gone. This is the call behind `rm`.

Three more facts matter here. On a symbolic link, `unlink` removes the link itself, never the file it points to. On a directory, Linux refuses with `EISDIR`. And removing a name changes the directory, not the file, so what you need is write permission on the directory that holds the name. You can unlink a read-only file in your own directory, but not your own file in a directory with mode `0555`: that fails with `EACCES`.

## Removing a directory: rmdir

```call
r = rmdir(path)
r: `0`, or `-1` with `errno` set
path: a directory with nothing left in it
```

Empty means nothing but `.` and `..`. If anything else is still there, `rmdir` fails with `ENOTEMPTY` and the directory stays. On anything that is not a directory, a symbolic link to one included, it fails with `ENOTDIR`.

That rule fixes the order. A directory can only go once its contents are gone, and a subdirectory only once its own contents are gone. So you work from the leaves up to the top, the reverse of the order in which [Make Directories](#/ex/make-directories) built a path:

```flow
[unlink `site/css/main.css`] --then--> [rmdir `site/css`]
[unlink `site/index.html`] --then--> [rmdir `site`]
```

## Look, but do not follow: lstat

Before you remove a name, you must know what it is. A directory needs its contents removed and then `rmdir`. Everything else, a regular file, a symbolic link, a FIFO, a socket, takes `unlink`. `stat` would tell you, but `stat` follows symbolic links: ask it about a link and it answers about the target. `lstat` answers about the name itself:

```call
r = lstat(path, &st)
r: `0`, or `-1` with `errno` set
path: the name to look at; a link is not followed
&st: filled in about the name itself
```

Picture a link, inside the tree you are deleting, that points to your home directory:

```flow
[`trash/home-link`] --stat() follows it--> {`/home/you`: a directory}
[`trash/home-link`] --lstat() stops--> [a symbolic link]
```

With `stat`, the link looks like a directory, and a remover would walk into it and empty your home directory. With `lstat`, `S_ISDIR(st.st_mode)` is false, the link goes to `unlink`, and its target is untouched. The same holds when the path you were handed is itself a link to a directory.

A link can also point back up the tree, so a walker that follows links can loop forever. Hard links cannot do this: Linux allows no hard links to directories, which is what keeps the directory structure a tree.

`struct dirent` has a `d_type` field that might save you the `lstat` call, but some filesystems always set it to `DT_UNKNOWN`. `lstat` works everywhere.

## Walking the tree: recursion

Directories nest to any depth, so the natural shape is a function that calls itself. For a directory, it handles each entry the same way it handled the top (the entry may be one file or a whole subtree), then removes the directory, now empty.

`readdir` hands you only the entry's name, like `main.c`. The system calls need the full path, `site/css/main.css`, so you glue `"<path>/<name>"` together in a buffer sized for it: `strlen(path) + 1 + strlen(name) + 1` bytes, for the slash and the final `'\0'`.

Skip `.` and `..`. They are real entries, and `..` is the parent: going into it would climb out of the tree you were asked to remove.

Each level keeps its own directory open while it works on a child:

```flow
[open: `site`] --child--> [open: `site/css`] --child--> [unlink `site/css/main.css`]
```

A tree 40 levels deep holds 40 directory descriptors at its deepest point: fine for normal trees, but very deep ones can hit the open-descriptor limit.

You also delete entries from a directory while you are still reading it. That is safe: removing names `readdir` already returned does not make it skip or repeat the others.

## Demo: removing names one by one

This program removes each name given on its command line: a directory with `rmdir`, anything else with `unlink`, after asking `lstat` which it is. It does not look inside directories, so you choose the order yourself.

```c rmone.c
/* rmone.c: remove each name given on the command line,
 * a file with unlink, an empty directory with rmdir. */
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>

int main(int argc, char *argv[]) {
    int status = 0;
    for (int i = 1; i < argc; i++) {
        const char *path = argv[i];
        struct stat st;
        if (lstat(path, &st) == -1) {
            perror(path);
            status = 1;
            continue;
        }
        if (S_ISDIR(st.st_mode)) {
            if (rmdir(path) == 0)
                printf("rmdir %s\n", path);
            else {
                perror(path);
                status = 1;
            }
        } else if (unlink(path) == 0) {
            printf("unlink %s: %lu name(s) left\n", path,
                   (unsigned long)st.st_nlink - 1);
        } else {
            perror(path);
            status = 1;
        }
    }
    return status;
}
```

1. `lstat` looks at each name without following it. A name that does not exist is reported, and the program moves on to the next one.
2. `S_ISDIR` picks the call: a real directory goes to `rmdir`, which only works when it is empty.
3. Everything else goes to `unlink`: regular files and symbolic links alike. `st_nlink` is the link count from before the call, so one less is the number of names the file still has.
4. Every failure is reported with `perror` and remembered in `status`, but the loop goes on. That suits a command-line tool; your `remove_tree` stops at the first error instead.

Build it, make a small site with a second hard link to its index page and a symbolic link to the whole directory, then remove things:

```console
$ gcc -Wall -Wextra -o rmone rmone.c
$ mkdir -p site/css
$ touch site/index.html site/css/main.css
$ ln site/index.html home.html
$ ln -s site site-link
$ ./rmone site-link site home.html
unlink site-link: 0 name(s) left
site: Directory not empty
unlink home.html: 1 name(s) left
$ ls site
css  index.html
$ ./rmone site/index.html site/css/main.css site/css site
unlink site/index.html: 0 name(s) left
unlink site/css/main.css: 0 name(s) left
rmdir site/css
rmdir site
$ ./rmone site
site: No such file or directory
```

`lstat` saw `site-link` as a link, so `unlink` removed the link and `site` was untouched. `rmdir site` failed with `ENOTEMPTY` while it still had contents. Removing `home.html` left the page with one name, `site/index.html`, and the data went only when that name went too. The second run worked because the names were listed leaves first, the order your `remove_tree` must find on its own by reading each directory.

## Stopping at the first error

A remover can fail halfway. Say a file sits in a directory you may not write to: its `unlink` fails with `EACCES`. If you carry on, every `rmdir` on the way up fails with `ENOTEMPTY`, which hides the real reason. Stop at the first error and return it.

Stopping early still has to clean up. Every level on the way back has a directory open and maybe a path buffer: close and free them. `closedir` can change `errno`, so save it and put it back, as in [Copy a File](#/ex/copy-file).

## Your turn

```c
int remove_tree(const char *path);
```

- Look at `path` with `lstat`.
- If it is not a directory (a file, a symbolic link, a FIFO...), remove it with `unlink`.
- If it is a directory, first remove everything inside it: read its entries with `opendir`/`readdir`, skip `.` and `..`, and call `remove_tree` on `"<path>/<name>"` for each one. Then close the directory and remove it, now empty, with `rmdir`.
- Never follow symbolic links. A link to a directory, inside the tree or given as `path` itself, is removed as a link; the directory it points to and its contents stay.
- Return `0` on success. On failure return `-1` with `errno` set by the call that failed (`ENOENT` for a missing path, `ENOTDIR` for `"file.txt/inside"`, `EACCES` for a file in a directory you may not write to...). Stop at the first error and report it, not a later one: once a file could not be removed, the `rmdir` of its directory would only add an `ENOTEMPTY`.
- Close every directory you open and free every buffer, on the error paths too. The tests call `remove_tree` many times with a low limit on open descriptors.

The tests remove a single file, an empty directory, a nested tree with a hidden file (and check that a sibling file stays), a tree 40 directories deep, a directory of 200 files, and dangling links and FIFOs. They check that links inside the tree and a link given as `path` are removed without touching their targets, that `ENOENT`, `ENOTDIR` and `EACCES` come back, that both open directories are closed after the `EACCES`, and that 50 calls in a row work with only 32 descriptors allowed.

## Things to know

- Build each child path in a buffer sized for it (`strlen(path) + 1 + strlen(name) + 1`, with `malloc` and `snprintf`). A fixed-size buffer silently truncates long paths: in the deep-tree test they are over 500 bytes.
- The `ENOTDIR` for `"file.txt/inside"` comes from `lstat` itself. You do not have to check the middle of the path yourself.
- When removal stops at an error, part of the tree may already be gone. That is expected: `rm -r` behaves the same way.
- The `EACCES` test locks a directory with mode `0555`. It is skipped when the tests run as root, since root may delete anywhere.

## Summary

- `unlink` removes a name, not a file. The data goes when the last name is gone and no process has the file open. On a symbolic link it removes the link; on a directory it fails with `EISDIR`.
- Removing a name needs write permission on the directory that holds it, not on the file.
- `rmdir` removes only an empty directory (otherwise `ENOTEMPTY`), so a tree is removed from the bottom up.
- `stat` follows symbolic links and `lstat` does not. A remover must use `lstat`, or it will walk into whatever a link points to.
- A recursive walk skips `.` and `..`, builds each child's full path, and keeps one directory open per level.
- Report the first error, and close and free everything on the way out.

That completes the file system unit. Next, [Fork Basics](#/ex/fork-basics) leaves files behind and starts a second process.

## Useful man pages

`man 2 lstat`, `man 2 unlink`, `man 2 rmdir`, `man 3 opendir`, `man 3 readdir`, `man 7 symlink`
