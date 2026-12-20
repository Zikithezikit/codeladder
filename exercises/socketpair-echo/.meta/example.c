#include <errno.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "socketpair_echo.h"

/* Send all len bytes. MSG_NOSIGNAL: a peer that has gone away gives
 * EPIPE, not a SIGPIPE that would kill the process. */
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

int echo_serve(int fd) {
    char buf[4096];
    for (;;) {
        ssize_t n = recv(fd, buf, sizeof buf, 0);
        if (n == 0) {
            return 0; /* end of input */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        /* recv returns whatever has arrived so far: echo that much. */
        if (send_all(fd, buf, (size_t)n) == -1) {
            return -1;
        }
    }
}

static pid_t wait_child(pid_t pid) {
    pid_t r;
    do {
        r = waitpid(pid, NULL, 0);
    } while (r == -1 && errno == EINTR);
    return r;
}

ssize_t echo_through_child(const char *msg, size_t len, char *reply, size_t size) {
    int sv[2], saved;
    char sink[4096];
    size_t total = 0;
    pid_t pid;

    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == -1) {
        return -1;
    }
    pid = fork();
    if (pid == -1) {
        saved = errno;
        close(sv[0]);
        close(sv[1]);
        errno = saved;
        return -1;
    }
    if (pid == 0) {
        /* The service: sv[1] is its end of the connection. */
        close(sv[0]);
        _exit(echo_serve(sv[1]) == 0 ? 0 : 1);
    }
    close(sv[1]);

    /* Send everything, then say "no more input" while still able to read. */
    if (send_all(sv[0], msg, len) == -1 || shutdown(sv[0], SHUT_WR) == -1) {
        goto fail;
    }
    for (;;) {
        char *dst = total < size ? reply + total : sink;
        size_t room = total < size ? size - total : sizeof sink;
        ssize_t n = recv(sv[0], dst, room, 0);
        if (n == 0) {
            break; /* the child closed its end: the whole reply is here */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            goto fail;
        }
        total += (size_t)n;
    }

    close(sv[0]);
    if (wait_child(pid) == -1) {
        return -1;
    }
    return (ssize_t)total;

fail:
    saved = errno;
    close(sv[0]); /* the child sees end of input and exits */
    wait_child(pid);
    errno = saved;
    return -1;
}
