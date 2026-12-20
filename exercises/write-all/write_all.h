#ifndef WRITE_ALL_H
#define WRITE_ALL_H

#include <stddef.h>
#include <sys/types.h>

/*
 * Write all count bytes from buf to fd, calling write() as many times as
 * needed: after a partial write, write the rest; after EINTR, try again.
 *
 * Returns 0 once every byte is written. On failure returns -1 and leaves
 * errno set by the write() that failed.
 */
int write_all(int fd, const void *buf, size_t count);

/*
 * Read exactly count bytes from fd into buf, calling read() as many times
 * as needed and retrying after EINTR. Never reads more than count bytes.
 *
 * Returns the number of bytes read: count, or fewer only if end of file
 * came first (0 if fd was already at end of file). On failure returns -1
 * and leaves errno set by the read() that failed.
 */
ssize_t read_exactly(int fd, void *buf, size_t count);

#endif
