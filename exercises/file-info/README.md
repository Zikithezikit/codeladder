# File Info

Write `file_info`, the heart of `ls -l` and `stat`: ask the kernel what kind of file a path is, how big it is, who may use it and how many names it has.

## Instructions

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

## Things to know

- `st_mode` packs two things: the file type in the high bits and the permission bits in the low 12 bits. Use the `S_IS*` macros for the type and `& 07777` for the permissions; never compare `st_mode` with a plain number.
- `stat` follows symbolic links and `lstat` does not. A link whose target is gone (a *dangling* link) makes `stat` fail with `ENOENT`, while `lstat` still succeeds and reports `S_IFLNK`.
- The size of a symbolic link is the length of the path stored in it, not the size of its target.
- A file's name is just a link to it. `link("a", "b")` gives the same file a second name, and `st_nlink` counts the names. The file's data goes away only when the last name is removed and no one has it open.
- `st_size` counts holes: write one byte at offset 1 MiB and the size is 1 MiB + 1, even though almost no disk space is used.
- `ENOTDIR` means a path used a non-directory as a directory, as in `notes.txt/inside`.

## Useful man pages

`man 2 stat`, `man 2 lstat`, `man 2 fstat`, `man 7 inode`, `man 7 symlink`, `man 2 link`
