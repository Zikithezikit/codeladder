# List a Directory

Write `list_directory`, the core of `ls`: read the entries of a directory with `opendir` and `readdir`, and hand them back as a sorted array of names.

## Instructions

```c
int list_directory(const char *path, char ***names);
void free_names(char **names);
```

- Open the directory with `opendir`, read every entry with `readdir`, and close it with `closedir`.
- Skip the `.` and `..` entries. Keep everything else, hidden files (names starting with `.`) included. Do not descend into subdirectories: a subdirectory is just one more name.
- Copy each name (`strdup`) into a `malloc`'d array of `char *` that you grow as needed. End the array with a `NULL` pointer.
- Sort the names in `strcmp` order (`qsort` does it), store the array in `*names` and return the number of names. An empty directory gives `0` and an array holding only `NULL`.
- On failure return `-1` with `errno` set by the call that failed (`ENOENT` for a missing directory, `ENOTDIR` for a regular file), and leave `*names` unchanged.
- Free everything you allocated and close the directory on every path, the error paths included. The tests call `list_directory` many times with a low limit on open descriptors.
- `free_names` frees every string, then the array. It does nothing for `NULL`.

## Things to know

- A directory is a file holding (name, inode number) pairs. `opendir` opens it and `readdir` returns one `struct dirent` at a time; you only need its `d_name` field.
- The kernel returns entries in no useful order (it depends on the filesystem), which is why `ls` sorts. `strcmp` compares bytes, so `"10"` comes before `"9"` and `"Zebra"` before `"apple"`.
- `readdir` returns `NULL` both at the end of the directory and on error. Set `errno = 0` before each call; if it returns `NULL` and `errno` is still `0`, you reached the end.
- The `struct dirent` that `readdir` returns lives inside the `DIR` and is overwritten by the next call and freed by `closedir`. Copy the name, never keep the pointer.
- `opendir` uses a file descriptor (see `dirfd`). Forgetting `closedir` leaks one descriptor per call, and a process can only have so many open (`ulimit -n`), after which `open` fails with `EMFILE`.
- `qsort` passes your comparison function pointers to the array elements. Your elements are `char *`, so the arguments are really `char *const *`: `return strcmp(*(char *const *)a, *(char *const *)b);`.

## Useful man pages

`man 3 opendir`, `man 3 readdir`, `man 3 closedir`, `man 3 qsort`, `man 3 strdup`, `man 2 getdents`
