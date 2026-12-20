/* A correct pipe-message solution that closes the pipe ends through a helper. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#include "pipe_message.h"

static void xclose(int fd) {
    int saved = errno;
    close(fd);
    errno = saved;
}

static int send_all(int fd, const char *p, size_t len) {
    while (len) {
        ssize_t n = write(fd, p, len);
        if (n == -1) {
            if (errno == EINTR) continue;
            return -1;
        }
        p += n;
        len -= (size_t)n;
    }
    return 0;
}

static int reap(pid_t pid) {
    int st;
    while (waitpid(pid, &st, 0) == -1) {
        if (errno != EINTR) return -1;
    }
    return WIFEXITED(st) ? WEXITSTATUS(st) : WIFSIGNALED(st) ? 128 + WTERMSIG(st) : -1;
}

int send_to_child(const char *msg, size_t len, int (*reader)(int fd)) {
    int fd[2];
    if (pipe2(fd, O_CLOEXEC) != 0)
        return -1;

    pid_t child = fork();
    if (child == -1) {
        int e = errno;
        xclose(fd[0]);
        xclose(fd[1]);
        errno = e;
        return -1;
    }
    if (!child) {
        xclose(fd[1]);
        _exit(reader(fd[0]));
    }
    xclose(fd[0]);
    int rc = send_all(fd[1], msg, len);
    int e = errno;
    xclose(fd[1]);
    int code = reap(child);
    if (rc == -1) {
        errno = e;
        return -1;
    }
    return code;
}
