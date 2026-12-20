#ifndef APPEND_LOG_H
#define APPEND_LOG_H

/*
 * Open the log file at path for appending, creating it if it does not
 * exist (permissions 0644, before the umask). Existing contents are kept.
 *
 * Returns the new file descriptor. On failure returns -1 and leaves errno
 * set by the system call that failed.
 */
int open_log(const char *path);

/*
 * Append line followed by a '\n' to the log open on fd, using a single
 * write() call, so that concurrent writers never split or overwrite each
 * other's lines. Does not close fd.
 *
 * line must not contain '\n': if it does, nothing is written and the
 * function fails with errno set to EINVAL.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set.
 */
int log_line(int fd, const char *line);

#endif
