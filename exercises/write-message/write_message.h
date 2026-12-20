#ifndef WRITE_MESSAGE_H
#define WRITE_MESSAGE_H

/*
 * Write message (a NUL-terminated string, without the terminating NUL) to
 * the file at path.
 *
 * The file is created if it does not exist (permissions 0644, before the
 * umask) and truncated if it does, so afterwards it holds exactly message.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * system call that failed.
 */
int write_message(const char *path, const char *message);

#endif
