#ifndef PIPE_MESSAGE_H
#define PIPE_MESSAGE_H

#include <stddef.h>

/*
 * Send a message to a child process through a pipe.
 *
 * Creates a pipe and forks a child. The child calls reader(fd), where fd is
 * the read end of the pipe, and exits with reader's return value as its
 * exit status. The child must never return from send_to_child.
 *
 * The parent writes all len bytes of msg into the pipe, closes its end so
 * the child sees end of file, and waits for the child.
 *
 * Each process closes the pipe end it does not use: the child the write
 * end, the parent the read end.
 *
 * Returns the child's exit status (0 to 255). If the child was killed by a
 * signal, returns 128 + the signal number, as the shell does. On failure
 * returns -1 and leaves errno set by the system call that failed. On a
 * failure after the pipe was created, both pipe ends are closed, and a child
 * that was started is still waited for.
 */
int send_to_child(const char *msg, size_t len, int (*reader)(int fd));

#endif
