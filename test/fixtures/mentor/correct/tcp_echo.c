/* Correct code: a loopback TCP server socket and a client. */
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

int listen_loopback(unsigned short port, unsigned short *bound) {
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    int fd, one = 1, saved;

    fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd == -1) {
        return -1;
    }
    if (setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one) == -1) {
        goto fail;
    }
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (bind(fd, (struct sockaddr *)&addr, sizeof addr) == -1 || listen(fd, 8) == -1) {
        goto fail;
    }
    if (getsockname(fd, (struct sockaddr *)&addr, &len) == -1) {
        goto fail;
    }
    *bound = ntohs(addr.sin_port);
    return fd;

fail:
    saved = errno;
    close(fd);
    errno = saved;
    return -1;
}

int serve_one(int listener) {
    struct sockaddr_in peer;
    socklen_t len;
    char buf[256];
    ssize_t n;
    int conn;

    len = sizeof peer;
    do {
        conn = accept(listener, (struct sockaddr *)&peer, &len);
    } while (conn == -1 && errno == EINTR);
    if (conn == -1) {
        return -1;
    }
    while ((n = read(conn, buf, sizeof buf)) > 0) {
        if (write(conn, buf, (size_t)n) != n) {
            break;
        }
    }
    if (n == -1) {
        int saved = errno;
        close(conn);
        errno = saved;
        return -1;
    }
    return close(conn);
}

int connect_loopback(unsigned short port) {
    struct sockaddr_in addr = {0};
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd < 0) {
        return -1;
    }
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    if (inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr) != 1 ||
        connect(fd, (struct sockaddr *)&addr, sizeof addr) == -1) {
        int saved = errno;
        close(fd);
        errno = saved;
        return -1;
    }
    return fd;
}
