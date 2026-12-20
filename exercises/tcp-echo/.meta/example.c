#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "tcp_echo.h"

/* 127.0.0.1:port. Addresses and ports go in network byte order. */
static void loopback_address(struct sockaddr_in *addr, uint16_t port) {
    memset(addr, 0, sizeof *addr);
    addr->sin_family = AF_INET;
    addr->sin_port = htons(port);
    addr->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
}

/* close() for error paths: keeps the errno of the call that failed. */
static void close_keep_errno(int fd) {
    int saved = errno;
    close(fd);
    errno = saved;
}

int tcp_listen(uint16_t port, uint16_t *bound_port) {
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    int one = 1;
    int fd = socket(AF_INET, SOCK_STREAM, 0);

    if (fd == -1) {
        return -1;
    }
    loopback_address(&addr, port);
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one) == -1 ||
        bind(fd, (struct sockaddr *)&addr, sizeof addr) == -1 ||
        listen(fd, 16) == -1 ||
        getsockname(fd, (struct sockaddr *)&addr, &len) == -1) {
        close_keep_errno(fd);
        return -1;
    }
    if (bound_port != NULL) {
        *bound_port = ntohs(addr.sin_port);
    }
    return fd;
}

int tcp_connect(uint16_t port) {
    struct sockaddr_in addr;
    int fd = socket(AF_INET, SOCK_STREAM, 0);

    if (fd == -1) {
        return -1;
    }
    loopback_address(&addr, port);
    if (connect(fd, (struct sockaddr *)&addr, sizeof addr) == -1) {
        close_keep_errno(fd);
        return -1;
    }
    return fd;
}

static int send_all(int fd, const char *buf, size_t len) {
    while (len > 0) {
        ssize_t n = send(fd, buf, len, MSG_NOSIGNAL);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        buf += n;
        len -= (size_t)n;
    }
    return 0;
}

int tcp_echo_one(int listen_fd) {
    char buf[4096];
    int conn;

    do {
        conn = accept(listen_fd, NULL, NULL);
    } while (conn == -1 && errno == EINTR);
    if (conn == -1) {
        return -1;
    }

    for (;;) {
        /* TCP is a byte stream: recv returns whatever has arrived so far. */
        ssize_t n = recv(conn, buf, sizeof buf, 0);
        if (n == 0) {
            break; /* the client shut down its sending side */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            close_keep_errno(conn);
            return -1;
        }
        if (send_all(conn, buf, (size_t)n) == -1) {
            close_keep_errno(conn);
            return -1;
        }
    }
    return close(conn);
}
