#ifndef NAMED_PIPE_H
#define NAMED_PIPE_H

#include <stddef.h>
#include <sys/types.h>

/*
 * Make sure a FIFO (named pipe) exists at path.
 *
 * Creates it with permissions 0600 (before the umask). A FIFO that already
 * exists at path is fine: either side of a conversation may create it.
 *
 * Returns 0 on success. On failure returns -1 with errno set: EEXIST if
 * something that is not a FIFO (a regular file, a directory, ...) is
 * already at path, otherwise the error of the failing system call.
 */
int make_fifo(const char *path);

/*
 * Send a message through the FIFO at path, creating it if needed (see
 * make_fifo). Opens it for writing, which waits until a reader opens it
 * too, writes all len bytes of msg, and closes it.
 *
 * Returns 0 on success, -1 with errno set on failure.
 */
int fifo_send(const char *path, const char *msg, size_t len);

/*
 * Receive a message from the FIFO at path, creating it if needed (see
 * make_fifo). Opens it for reading, which waits until a writer opens it
 * too, reads into buf until end of file or until size bytes are stored,
 * and closes it. No '\0' is added.
 *
 * Returns the number of bytes stored in buf, or -1 with errno set on
 * failure.
 */
ssize_t fifo_receive(const char *path, char *buf, size_t size);

#endif
