#ifndef REDIRECT_STDOUT_H
#define REDIRECT_STDOUT_H

/*
 * Call callback(arg) with standard output (file descriptor 1) redirected to
 * the file at path, which is created if it does not exist (permissions
 * 0644, before the umask) and truncated if it does.
 *
 * Everything the callback writes to standard output, with write(1, ...) or
 * with stdio such as printf, ends up in the file. Output buffered by stdio
 * before the call does not. When redirect_stdout returns, descriptor 1
 * refers to the original standard output again, and no extra descriptors
 * are left open.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * call that failed; if the redirection could not be set up, the callback
 * is not called.
 */
int redirect_stdout(const char *path, void (*callback)(void *arg), void *arg);

#endif
