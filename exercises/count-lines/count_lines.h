#ifndef COUNT_LINES_H
#define COUNT_LINES_H

#include <stddef.h>

struct counts {
    size_t lines; /* lines; a last line without a final '\n' counts too */
    size_t words; /* runs of characters that are not white space */
    size_t bytes; /* all bytes */
};

/*
 * Count the lines, words and bytes that can be read from fd, from its
 * current position to the end, reading through a fixed-size buffer.
 * Does not close fd: the caller opened it, the caller closes it.
 *
 * Returns 0 and fills in *counts on success. On failure returns -1 and
 * leaves errno set by the system call that failed.
 */
int count_fd(int fd, struct counts *counts);

/*
 * Open the file at path, count it with count_fd, and close it again.
 *
 * Returns 0 and fills in *counts on success. On failure returns -1 and
 * leaves errno set by the system call that failed.
 */
int count_file(const char *path, struct counts *counts);

#endif
