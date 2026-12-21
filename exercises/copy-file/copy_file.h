#ifndef COPY_FILE_H
#define COPY_FILE_H

/*
 * Copy the contents of the file at src to the file at dst.
 *
 * src is opened first; if that fails, dst is not created. dst is created if
 * it does not exist (permissions 0644, before the umask) and truncated if it
 * does. Every descriptor opened is closed again, on error paths too.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * system call that failed.
 */
int copy_file(const char *src, const char *dst);

#endif
