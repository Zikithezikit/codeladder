#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "fork_basics.h"

pid_t spawn_child(int exit_code) {
    pid_t pid = fork();
    if (pid == 0) {
        /* The child: _exit, not exit, so it does not flush the stdio
         * buffers it inherited from the parent a second time. */
        _exit(exit_code);
    }
    return pid; /* the parent: the child's pid, or -1 if fork failed */
}

/* Write all of a short line, retrying after partial writes and interruptions. */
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

/* Open path with flags and write line to it. Returns 0 or -1 (errno set). */
static int write_line(const char *path, int flags, const char *line) {
    int fd, saved;
    fd = open(path, flags, 0644);
    if (fd == -1) {
        return -1;
    }
    if (write_all(fd, line, strlen(line)) == -1) {
        saved = errno;
        close(fd);
        errno = saved;
        return -1;
    }
    return close(fd);
}

pid_t fork_and_report(const char *path) {
    char line[100];
    pid_t pid;

    pid = fork();
    if (pid == -1) {
        return -1;
    }
    if (pid == 0) {
        snprintf(line, sizeof line, "child pid=%d ppid=%d\n", (int)getpid(), (int)getppid());
        _exit(write_line(path, O_WRONLY | O_CREAT | O_TRUNC, line) == 0 ? 0 : 1);
    }

    /* Waiting both reaps the child and guarantees its line is written first. */
    while (waitpid(pid, NULL, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    snprintf(line, sizeof line, "parent pid=%d child=%d\n", (int)getpid(), (int)pid);
    if (write_line(path, O_WRONLY | O_APPEND, line) == -1) {
        return -1;
    }
    return pid;
}
