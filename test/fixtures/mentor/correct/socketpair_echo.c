/* Correct code: echo over a socketpair with a forked child. */
#include <errno.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

static int write_all(int fd, const char *buf, size_t len) {
    while (len > 0) {
        ssize_t n = write(fd, buf, len);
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

static void echo_child(int fd) {
    char buf[512];
    ssize_t n;
    while ((n = read(fd, buf, sizeof buf)) != 0) {
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            _exit(1);
        }
        if (write_all(fd, buf, (size_t)n) == -1) {
            _exit(1);
        }
    }
    _exit(0);
}

ssize_t echo_roundtrip(const char *msg, size_t len, char *out, size_t size) {
    int sv[2], status, saved;
    size_t got = 0;
    pid_t pid;

    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == -1) {
        return -1;
    }
    switch (pid = fork()) {
    case -1:
        saved = errno;
        close(sv[0]);
        close(sv[1]);
        errno = saved;
        return -1;
    case 0:
        close(sv[0]);
        echo_child(sv[1]);
        _exit(1);
    default:
        break;
    }
    close(sv[1]);
    if (write_all(sv[0], msg, len) == -1 || shutdown(sv[0], SHUT_WR) == -1) {
        saved = errno;
        close(sv[0]);
        waitpid(pid, &status, 0);
        errno = saved;
        return -1;
    }
    while (got < size) {
        ssize_t n = read(sv[0], out + got, size - got);
        if (n == 0) {
            break;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            close(sv[0]);
            waitpid(pid, &status, 0);
            errno = saved;
            return -1;
        }
        got += (size_t)n;
    }
    close(sv[0]);
    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    return (ssize_t)got;
}
