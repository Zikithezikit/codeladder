# Make Directories

Write `make_directories`, your own `mkdir -p`: create a directory and every missing directory above it, one `mkdir` call per path component.

## Instructions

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

## Things to know

- `mkdir` creates exactly one directory. Its parent must already exist, or it fails with `ENOENT`.
- `mkdir` fails with `EEXIST` whenever the name is taken, by a directory, a file or a symbolic link. To tell them apart, `stat` the path: `S_ISDIR` tells you whether it is (or points to) a directory.
- You do not have to check the middle components yourself. If `"notes.txt"` is a file, `mkdir("notes.txt")` says `EEXIST`, and the next call, `mkdir("notes.txt/sub")`, fails with `ENOTDIR` on its own.
- The mode you pass is filtered by the process umask: the directory gets `mode & ~umask`. With the usual umask `022`, `0777` becomes `0755`.
- The kernel ignores extra slashes in paths: `"x//y/"` names the same directory as `"x/y"`.
- Checking with `stat` first and then calling `mkdir` leaves a gap in which another process can create the directory. Calling `mkdir` and handling `EEXIST` has no such race.

## Useful man pages

`man 2 mkdir`, `man 2 stat`, `man 2 umask`, `man 1 mkdir`
