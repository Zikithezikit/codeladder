#ifndef TCP_ECHO_H
#define TCP_ECHO_H

#include <stdint.h>

/*
 * Create a TCP socket listening on 127.0.0.1 (the loopback interface) at
 * the given port. Port 0 lets the kernel pick a free port.
 *
 * Sets SO_REUSEADDR before bind(), so the port can be used again right
 * after an earlier server on it has closed its connections. Listens with
 * a backlog of 16. If bound_port is not NULL, stores the port the socket
 * is actually bound to (asked from the kernel with getsockname()) there,
 * in host byte order.
 *
 * Returns the listening socket. On failure returns -1 and leaves errno set
 * by the call that failed (EADDRINUSE if another socket already listens
 * on the port); no socket is left open.
 */
int tcp_listen(uint16_t port, uint16_t *bound_port);

/*
 * Connect a new TCP socket to 127.0.0.1 at the given port.
 *
 * Returns the connected socket. On failure returns -1 and leaves errno set
 * by the call that failed (ECONNREFUSED if nothing listens on the port);
 * no socket is left open.
 */
int tcp_connect(uint16_t port);

/*
 * Serve one client: accept() the next connection on the listening socket
 * listen_fd, send back every byte received on it until the client shuts
 * down its sending side (recv() returns 0), then close the connection.
 * listen_fd stays open.
 *
 * Sends with MSG_NOSIGNAL and retries after EINTR. Returns 0 on success.
 * On failure returns -1 and leaves errno set by the call that failed
 * (EINVAL if listen_fd is a socket that is not listening); the
 * connection, if one was accepted, is closed.
 */
int tcp_echo_one(int listen_fd);

#endif
