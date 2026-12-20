#ifndef EXPLAIN_ERRNO_H
#define EXPLAIN_ERRNO_H

/*
 * Try to open path with the given flags (mode 0644 if flags include
 * O_CREAT). If open succeeds, close the descriptor again and return 0.
 * If it fails, return the error number open stored in errno (a positive
 * value such as ENOENT).
 */
int try_open(const char *path, int flags);

/*
 * Write a description of the current errno value to standard error
 * (file descriptor 2), as one line:
 *
 *     "<context>: <strerror(errno)>\n"
 *
 * or just "<strerror(errno)>\n" if context is NULL or empty.
 *
 * errno has the same value when print_error returns as when it was
 * called, even if writing to standard error fails.
 */
void print_error(const char *context);

#endif
