#ifndef READ_WITH_TIMEOUT_H
#define READ_WITH_TIMEOUT_H

#include <stddef.h>
#include <sys/types.h>

/*
 * Read up to count bytes from fd into buf, waiting at most timeout_ms
 * milliseconds for data to arrive.
 *
 * Waits with poll() until fd is readable, then calls read() once. A
 * timeout_ms of 0 checks without waiting; a negative timeout_ms waits
 * without a limit. If a signal handler interrupts the wait (poll() fails
 * with EINTR), waits again, but only for the time that is left: signals
 * make the wait neither shorter nor longer. fd itself is left as it was
 * (it is not made nonblocking).
 *
 * Returns the number of bytes read, which is 0 at end of file. Returns -1
 * with errno set to ETIMEDOUT if fd did not become readable in time. On
 * other failures returns -1 and leaves errno set by poll() or read() (for
 * example EBADF if fd is not open).
 */
ssize_t read_with_timeout(int fd, void *buf, size_t count, int timeout_ms);

#endif
