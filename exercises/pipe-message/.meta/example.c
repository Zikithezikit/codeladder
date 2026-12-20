#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "pipe_message.h"

/* Write all len bytes, retrying after partial writes and interruptions. */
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

/* Wait for pid, retrying if a signal interrupts the wait. */
static int wait_for(pid_t pid, int *status) {
    while (waitpid(pid, status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    return 0;
}

int send_to_child(const char *msg, size_t len, int (*reader)(int fd)) {
    int fds[2], status, saved;
    pid_t pid;

    if (pipe(fds) == -1) {
        return -1;
    }
    pid = fork();
    if (pid == -1) {
        saved = errno;
        close(fds[0]);
        close(fds[1]);
        errno = saved;
        return -1;
    }
    if (pid == 0) {
        /* Child: keep only the read end. While any write end is open,
         * read() cannot report end of file. */
        close(fds[1]);
        _exit(reader(fds[0]));
    }

    /* Parent: keep only the write end. */
    close(fds[0]);
    if (write_all(fds[1], msg, len) == -1) {
        saved = errno;
        close(fds[1]);
        wait_for(pid, &status);
        errno = saved;
        return -1;
    }
    if (close(fds[1]) == -1) {
        saved = errno;
        wait_for(pid, &status);
        errno = saved;
        return -1;
    }
    if (wait_for(pid, &status) == -1) {
        return -1;
    }
    if (WIFSIGNALED(status)) {
        return 128 + WTERMSIG(status);
    }
    return WEXITSTATUS(status);
}
