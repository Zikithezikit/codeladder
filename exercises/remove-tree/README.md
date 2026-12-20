# Remove a Tree

Write `remove_tree`, your own `rm -r`: delete a directory and everything in it, without ever following a symbolic link out of the tree.

## Instructions

```c
int remove_tree(const char *path);
```

- Look at `path` with `lstat`.
- If it is not a directory (a file, a symbolic link, a FIFO...), remove it with `unlink`.
- If it is a directory, first remove everything inside it: read its entries with `opendir`/`readdir`, skip `.` and `..`, and call `remove_tree` on `"<path>/<name>"` for each one. Then close the directory and remove it, now empty, with `rmdir`.
- Never follow symbolic links. A link to a directory, inside the tree or given as `path` itself, is removed as a link; the directory it points to and its contents stay.
- Return `0` on success. On failure return `-1` with `errno` set by the call that failed (`ENOENT` for a missing path, `ENOTDIR` for `"file.txt/inside"`, `EACCES` for a file in a directory you may not write to...). Stop at the first error and report it, not a later one: once a file could not be removed, the `rmdir` of its directory would only add an `ENOTEMPTY`.
- Close every directory you open and free every buffer, on the error paths too. The tests call `remove_tree` many times with a low limit on open descriptors.

## Things to know

- `rmdir` only removes an empty directory (otherwise `ENOTEMPTY`), and `unlink` refuses directories (`EISDIR`). That is why removal has to go bottom-up: contents first, then the directory.
- `stat` follows symbolic links, `lstat` does not. With `stat`, a link to `/home` inside your tree looks like a directory, and your `remove_tree` would happily empty `/home`. Always use `lstat` here. (`struct dirent` has a `d_type` field too, but some filesystems always set it to `DT_UNKNOWN`; `lstat` always works.)
- `unlink` on a symbolic link removes the link, never its target.
- Deleting the entries `readdir` has already returned while you keep reading the same directory is fine; it does not make `readdir` skip or repeat entries.
- Build each child path in a buffer sized for it (`strlen(path) + 1 + strlen(name) + 1`, with `malloc` and `snprintf`). A fixed-size buffer silently truncates long paths.
- Each level of recursion keeps one directory open. That is fine for normal trees; very deep trees can run into the open-descriptor limit.

## Useful man pages

`man 2 lstat`, `man 2 unlink`, `man 2 rmdir`, `man 3 opendir`, `man 3 readdir`, `man 7 symlink`
