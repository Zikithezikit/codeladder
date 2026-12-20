#ifndef SOCKETPAIR_ECHO_H
#define SOCKETPAIR_ECHO_H

#include <stddef.h>
#include <sys/types.h>

/*
 * The echo service. Reads from the connected stream socket fd and sends
 * every byte back on the same socket, until end of input (the peer shut
 * down its sending side, or closed its socket).
 *
 * Sends with send(..., MSG_NOSIGNAL), so that a peer that has gone away
 * makes send() fail with EPIPE instead of killing the process with
 * SIGPIPE. Retries after EINTR. Does not close fd.
 *
 * Returns 0 at end of input. On failure returns -1 and leaves errno set by
 * the call that failed.
 */
int echo_serve(int fd);

/*
 * Send len bytes of msg to an echo service in a child process and collect
 * the reply.
 *
 * Creates a connected pair of sockets with socketpair(AF_UNIX,
 * SOCK_STREAM, 0, ...) and forks. The child keeps one socket, runs
 * echo_serve() on it and ends with _exit(): status 0 if echo_serve()
 * returned 0, else 1. The parent keeps the other socket: it sends the
 * whole message, shuts down its sending side with shutdown(SHUT_WR) to
 * mark the end of input, and reads the reply until end of file. The first
 * size bytes of the reply go into reply; the rest is read and thrown away.
 * Then it closes its socket and waits for the child.
 *
 * The message is sent completely before the reply is read, so it must fit
 * in the sockets' buffers: up to 64 KiB is safe.
 *
 * Returns the total number of bytes in the reply, which may be more than
 * size. On failure returns -1 and leaves errno set by the call that
 * failed; a child that was started is still waited for.
 */
ssize_t echo_through_child(const char *msg, size_t len, char *reply, size_t size);

#endif
