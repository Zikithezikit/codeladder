#include "ladder.h"

#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "tcp_echo.h"

#define BIG (512 * 1024)

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = ms / 1000;
    pause.tv_nsec = (ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL);
}

static unsigned char pattern(size_t i) {
    return (unsigned char)(i * 7 % 251);
}

static int send_all(int fd, const void *data, size_t len) {
    const char *p = data;
    while (len > 0) {
        ssize_t n = send(fd, p, len, MSG_NOSIGNAL);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        p += n;
        len -= (size_t)n;
    }
    return 0;
}

/* Read from fd until end of file, keeping at most size bytes. Returns the
 * total, or -1. */
static ssize_t recv_all(int fd, char *buf, size_t size) {
    size_t total = 0;
    for (;;) {
        char sink[4096];
        char *dst = total < size ? buf + total : sink;
        size_t room = total < size ? size - total : sizeof sink;
        ssize_t n = recv(fd, dst, room, 0);
        if (n == 0) {
            return (ssize_t)total;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        total += (size_t)n;
    }
}

/* Returns result. If it is -1, first closes the test's own sockets a, b
 * and c (-1 for none), keeping errno, so that the failure is reported
 * without a leaked descriptor. */
static int closing_on_failure(int result, int a, int b, int c) {
    if (result == -1) {
        int saved = errno;
        if (a != -1) {
            close(a);
        }
        if (b != -1) {
            close(b);
        }
        if (c != -1) {
            close(c);
        }
        errno = saved;
    }
    return result;
}

/* The descriptor number the next socket would get: the lowest free one. */
static int lowest_free_fd(void) {
    int fd = dup(0);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

static int int_option(int fd, int name) {
    int value = -1;
    socklen_t len = sizeof value;
    if (getsockopt(fd, SOL_SOCKET, name, &value, &len) == -1) {
        return -1;
    }
    return value;
}

static void test_listens_on_a_port_the_kernel_picks(void) {
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    uint16_t port = 0;
    int lfd;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(getsockname(lfd, (struct sockaddr *)&addr, &len));
    close(lfd);
    ASSERT_TRUE(port != 0);
    ASSERT_EQ_INT(AF_INET, addr.sin_family);
    ASSERT_EQ_STR("127.0.0.1", inet_ntoa(addr.sin_addr));
    /* *bound_port is in host byte order; sin_port is in network byte order. */
    ASSERT_EQ_INT(ntohs(addr.sin_port), port);
}

static void test_listens_on_the_port_it_is_given(void) {
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    uint16_t port, got = 0;
    int s, lfd;
    /* Find a free port: bind a plain socket to port 0, ask which port it
     * got, and close it again. */
    ASSERT_SYSCALL(s = socket(AF_INET, SOCK_STREAM, 0));
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    ASSERT_SYSCALL(closing_on_failure(bind(s, (struct sockaddr *)&addr, sizeof addr), s, -1, -1));
    ASSERT_SYSCALL(closing_on_failure(getsockname(s, (struct sockaddr *)&addr, &len), s, -1, -1));
    close(s);
    port = ntohs(addr.sin_port);
    /* EACCES or EADDRINUSE here can also be a missing htons(): the port
     * with its two bytes swapped may be below 1024, or taken. */
    ASSERT_SYSCALL(lfd = tcp_listen(port, &got));
    len = sizeof addr;
    ASSERT_SYSCALL(closing_on_failure(getsockname(lfd, (struct sockaddr *)&addr, &len), lfd, -1, -1));
    close(lfd);
    /* Another port here usually means a missing htons() or ntohs(). */
    ASSERT_EQ_INT(port, ntohs(addr.sin_port));
    ASSERT_EQ_INT(port, got);
}

static void test_listening_socket_is_tcp_with_so_reuseaddr(void) {
    int lfd, type, accepting, reuse;
    ASSERT_SYSCALL(lfd = tcp_listen(0, NULL));
    type = int_option(lfd, SO_TYPE);
    accepting = int_option(lfd, SO_ACCEPTCONN);
    reuse = int_option(lfd, SO_REUSEADDR);
    close(lfd);
    ASSERT_EQ_INT(SOCK_STREAM, type);
    ASSERT_EQ_INT(1, accepting); /* listen() was called */
    ASSERT_TRUE(reuse != 0);     /* SO_REUSEADDR is set */
}

static void test_connects_before_the_server_accepts(void) {
    struct sockaddr_in local, peer;
    socklen_t len = sizeof local;
    uint16_t port = 0;
    int lfd, cfd, afd;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    /* Nobody has called accept() yet: the kernel completes the connection
     * and queues it (that is what the backlog is for). */
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    ASSERT_SYSCALL(afd = closing_on_failure(accept(lfd, NULL, NULL), lfd, cfd, -1));
    close(lfd);
    ASSERT_SYSCALL(getsockname(cfd, (struct sockaddr *)&local, &len));
    len = sizeof peer;
    ASSERT_SYSCALL(getpeername(afd, (struct sockaddr *)&peer, &len));
    close(cfd);
    close(afd);
    /* The server sees the client's address and port. */
    ASSERT_EQ_STR("127.0.0.1", inet_ntoa(local.sin_addr));
    ASSERT_EQ_INT(ntohs(local.sin_port), ntohs(peer.sin_port));
}

static void test_connect_fails_with_econnrefused(void) {
    struct sockaddr_in addr;
    socklen_t len = sizeof addr;
    int s, r, err, lowest_before, lowest_after;
    ASSERT_SYSCALL(s = socket(AF_INET, SOCK_STREAM, 0));
    /* Reserve a free port, but do not listen on it. */
    memset(&addr, 0, sizeof addr);
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    ASSERT_SYSCALL(closing_on_failure(bind(s, (struct sockaddr *)&addr, sizeof addr), s, -1, -1));
    ASSERT_SYSCALL(closing_on_failure(getsockname(s, (struct sockaddr *)&addr, &len), s, -1, -1));
    lowest_before = lowest_free_fd();
    errno = 0;
    r = tcp_connect(ntohs(addr.sin_port));
    err = errno;
    lowest_after = lowest_free_fd();
    close(s);
    if (r != -1) {
        close(r);
    }
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(ECONNREFUSED, err);
    /* The socket that could not connect was closed. */
    ASSERT_EQ_INT(lowest_before, lowest_after);
}

static void test_listen_fails_with_eaddrinuse(void) {
    uint16_t port = 0;
    int lfd, r, err, lowest_before, lowest_after;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    /* SO_REUSEADDR does not let two sockets listen on the same port. */
    lowest_before = lowest_free_fd();
    errno = 0;
    r = tcp_listen(port, NULL);
    err = errno;
    lowest_after = lowest_free_fd();
    close(lfd);
    if (r != -1) {
        close(r);
    }
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EADDRINUSE, err);
    /* The socket that could not bind was closed. */
    ASSERT_EQ_INT(lowest_before, lowest_after);
}

static void test_echoes_one_client_and_closes_the_connection(void) {
    char buf[64];
    uint16_t port = 0;
    int lfd, cfd, lowest_before, lowest_after;
    ssize_t n;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    /* The whole request is queued before the server even accepts. */
    ASSERT_SYSCALL(send_all(cfd, "hello, tcp\n", 11));
    ASSERT_SYSCALL(shutdown(cfd, SHUT_WR));
    lowest_before = lowest_free_fd();
    ASSERT_SYSCALL(closing_on_failure(tcp_echo_one(lfd), lfd, cfd, -1));
    lowest_after = lowest_free_fd();
    if (lowest_after != lowest_before) {
        close(cfd);
        close(lfd);
    }
    /* The accepted connection was closed, not just shut down. (Left open,
     * the client would never see the end of the echo.) */
    ASSERT_EQ_INT(lowest_before, lowest_after);
    n = recv_all(cfd, buf, sizeof buf);
    close(cfd);
    /* The listening socket must still be open. */
    ASSERT_SYSCALL(fcntl(lfd, F_GETFD));
    close(lfd);
    ASSERT_EQ_INT(11, n);
    ASSERT_EQ_MEM("hello, tcp\n", 11, buf, 11);
}

static void test_echoes_data_that_arrives_in_pieces(void) {
    char buf[64];
    uint16_t port = 0;
    int lfd, cfd, status;
    ssize_t n;
    pid_t server;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    server = fork();
    if (server == 0) {
        close(cfd);
        _exit(tcp_echo_one(lfd) == 0 ? 0 : 1);
    }
    close(lfd);
    send_all(cfd, "one ", 4);
    sleep_ms(30);
    send_all(cfd, "two ", 4);
    sleep_ms(30);
    send_all(cfd, "three", 5);
    shutdown(cfd, SHUT_WR);
    n = recv_all(cfd, buf, sizeof buf);
    close(cfd);
    ASSERT_SYSCALL(server);
    ASSERT_EQ_INT(server, waitpid(server, &status, 0));
    ASSERT_EQ_INT(0, status); /* tcp_echo_one returned 0 */
    ASSERT_EQ_INT(13, n);
    ASSERT_EQ_MEM("one two three", 13, buf, 13);
}

/* More data than the socket buffers hold: the server runs in one child,
 * another child sends, and the test reads the echo at the same time. */
static void test_echoes_512_kib(void) {
    char *buf = malloc(BIG + 1);
    unsigned char *data = malloc(BIG);
    uint16_t port = 0;
    int lfd, cfd, status, i;
    pid_t server, writer;
    ssize_t n;
    for (i = 0; i < BIG; ++i) {
        data[i] = pattern((size_t)i);
    }
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    server = fork();
    if (server == 0) {
        close(cfd);
        _exit(tcp_echo_one(lfd) == 0 ? 0 : 1);
    }
    close(lfd);
    writer = fork();
    if (writer == 0) {
        _exit(send_all(cfd, data, BIG) == 0 && shutdown(cfd, SHUT_WR) == 0 ? 0 : 1);
    }
    n = recv_all(cfd, buf, BIG + 1);
    close(cfd);
    ASSERT_SYSCALL(server);
    ASSERT_SYSCALL(writer);
    ASSERT_EQ_INT(writer, waitpid(writer, &status, 0));
    ASSERT_EQ_INT(server, waitpid(server, &status, 0));
    ASSERT_EQ_INT(0, status); /* tcp_echo_one returned 0 */
    ASSERT_EQ_INT(BIG, n);
    ASSERT_TRUE(memcmp(data, buf, BIG) == 0);
    free(buf);
    free(data);
}

static void test_serves_clients_one_at_a_time(void) {
    char buf1[16], buf2[16];
    uint16_t port = 0;
    int lfd, c1, c2;
    ssize_t n1, n2;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(c1 = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    ASSERT_SYSCALL(c2 = closing_on_failure(tcp_connect(port), lfd, c1, -1));
    send_all(c1, "first", 5);
    shutdown(c1, SHUT_WR);
    send_all(c2, "second", 6);
    shutdown(c2, SHUT_WR);
    ASSERT_SYSCALL(closing_on_failure(tcp_echo_one(lfd), lfd, c1, c2));
    ASSERT_SYSCALL(closing_on_failure(tcp_echo_one(lfd), lfd, c1, c2));
    n1 = recv_all(c1, buf1, sizeof buf1);
    n2 = recv_all(c2, buf2, sizeof buf2);
    close(c1);
    close(c2);
    close(lfd);
    ASSERT_EQ_INT(5, n1);
    ASSERT_EQ_MEM("first", 5, buf1, 5);
    ASSERT_EQ_INT(6, n2);
    ASSERT_EQ_MEM("second", 6, buf2, 6);
}

static void test_listens_again_on_the_same_port_at_once(void) {
    char c;
    uint16_t port = 0, again = 0;
    int lfd, cfd, afd;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    ASSERT_SYSCALL(afd = closing_on_failure(accept(lfd, NULL, NULL), lfd, cfd, -1));
    /* The server side closes first, so its end of the connection waits in
     * TIME_WAIT (for a minute) and keeps holding the port. */
    close(afd);
    ASSERT_EQ_INT(0, recv(cfd, &c, 1, 0));
    close(cfd);
    close(lfd);
    /* A restarted server wants the same port back now, not in a minute. */
    ASSERT_SYSCALL(lfd = tcp_listen(port, &again));
    close(lfd);
    ASSERT_EQ_INT(port, again);
}

static void test_echo_one_fails_with_einval_on_a_socket_that_is_not_listening(void) {
    int s, r, err;
    ASSERT_SYSCALL(s = socket(AF_INET, SOCK_STREAM, 0));
    errno = 0;
    r = tcp_echo_one(s);
    err = errno;
    close(s);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EINVAL, err);
}

static void test_echo_one_fails_with_econnreset_and_closes_the_connection(void) {
    struct linger hard = {1, 0};
    uint16_t port = 0;
    int lfd, cfd, r, err, lowest_before, lowest_after;
    ASSERT_SYSCALL(lfd = tcp_listen(0, &port));
    ASSERT_SYSCALL(cfd = closing_on_failure(tcp_connect(port), lfd, -1, -1));
    /* Closing with a zero linger time aborts the connection: the client
     * sends a reset (RST) instead of the normal end of data (FIN). */
    setsockopt(cfd, SOL_SOCKET, SO_LINGER, &hard, sizeof hard);
    close(cfd);
    lowest_before = lowest_free_fd();
    errno = 0;
    r = tcp_echo_one(lfd);
    err = errno;
    lowest_after = lowest_free_fd();
    close(lfd);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(ECONNRESET, err);
    /* The accepted connection was closed on the error path too. */
    ASSERT_EQ_INT(lowest_before, lowest_after);
}

int main(void) {
    RUN_TEST(test_listens_on_a_port_the_kernel_picks,
             "tcp_listen listens on 127.0.0.1 on a port the kernel picks");
    RUN_TEST(test_listens_on_the_port_it_is_given,
             "tcp_listen listens on the port it is given (in network byte order)");
    RUN_TEST(test_listening_socket_is_tcp_with_so_reuseaddr,
             "tcp_listen makes a listening TCP socket with SO_REUSEADDR");
    RUN_TEST(test_connects_before_the_server_accepts,
             "tcp_connect connects, even before the server calls accept()");
    RUN_TEST(test_connect_fails_with_econnrefused,
             "tcp_connect fails with ECONNREFUSED when nothing listens on the port");
    RUN_TEST(test_listen_fails_with_eaddrinuse,
             "tcp_listen fails with EADDRINUSE when the port is taken");
    RUN_TEST(test_echoes_one_client_and_closes_the_connection,
             "tcp_echo_one echoes one client and closes the connection");
    RUN_TEST(test_echoes_data_that_arrives_in_pieces,
             "tcp_echo_one echoes data that arrives in several pieces");
    RUN_TEST(test_echoes_512_kib, "tcp_echo_one echoes 512 KiB, more than the socket buffers hold");
    RUN_TEST(test_serves_clients_one_at_a_time,
             "tcp_echo_one serves waiting clients one at a time, in order");
    RUN_TEST(test_listens_again_on_the_same_port_at_once,
             "tcp_listen can listen on a port again right after a connection on it closed");
    RUN_TEST(test_echo_one_fails_with_econnreset_and_closes_the_connection,
             "tcp_echo_one fails with ECONNRESET when the client aborts, and closes the connection");
    RUN_TEST(test_echo_one_fails_with_einval_on_a_socket_that_is_not_listening,
             "tcp_echo_one fails with EINVAL on a socket that is not listening");
    return ladder_done();
}
