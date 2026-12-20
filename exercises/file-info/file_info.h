#ifndef FILE_INFO_H
#define FILE_INFO_H

/* What kind of file a path or file descriptor refers to. */
enum file_kind {
    KIND_REGULAR,   /* a regular file */
    KIND_DIRECTORY, /* a directory */
    KIND_SYMLINK,   /* a symbolic link (only seen when links are not followed) */
    KIND_FIFO,      /* a named pipe (FIFO) */
    KIND_OTHER      /* anything else: devices, sockets */
};

/* The facts about one file that ls -l shows. */
struct file_info {
    enum file_kind kind;
    long long size;            /* size in bytes (st_size) */
    unsigned int permissions;  /* permission bits only: st_mode & 07777 */
    unsigned long links;       /* number of hard links (st_nlink) */
};

/*
 * Fill *info with the facts about the file at path.
 *
 * If follow_links is nonzero and path is a symbolic link, describe the file
 * the link points to (like stat). If follow_links is zero, describe the
 * link itself (like lstat).
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * system call that failed; *info is then left unchanged.
 */
int file_info(const char *path, int follow_links, struct file_info *info);

/*
 * Fill *info with the facts about the file open on descriptor fd (like
 * fstat).
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * system call that failed; *info is then left unchanged.
 */
int file_info_fd(int fd, struct file_info *info);

#endif
