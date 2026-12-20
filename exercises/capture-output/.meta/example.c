#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "capture_output.h"

/* Wait for pid, retrying if a signal interrupts the wait. */
static int wait_for(pid_t pid, int *status) {
    while (waitpid(pid, status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    return 0;
}

ssize_t capture_output(char *const argv[], char *buf, size_t size, int *status) {
    int fds[2], wstatus, saved;
    char discard[4096];
    size_t total = 0;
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
        /* Child: standard output becomes the write end of the pipe. */
        close(fds[0]);
        if (fds[1] != STDOUT_FILENO) {
            if (dup2(fds[1], STDOUT_FILENO) == -1) {
                _exit(127);
            }
            close(fds[1]);
        }
        execvp(argv[0], argv);
        _exit(127); /* only reached if exec failed */
    }

    /* Parent: without this close, read() would never see end of file. */
    close(fds[1]);
    for (;;) {
        /* Fill buf first; once it is full, keep draining the pipe into a
         * scratch buffer so the command can finish writing. */
        char *dst = total < size ? buf + total : discard;
        size_t room = total < size ? size - total : sizeof discard;
        ssize_t n = read(fds[0], dst, room);
        if (n == 0) {
            break;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            close(fds[0]); /* the command now gets SIGPIPE instead of blocking */
            wait_for(pid, &wstatus);
            errno = saved;
            return -1;
        }
        total += (size_t)n;
    }
    close(fds[0]);

    if (wait_for(pid, &wstatus) == -1) {
        return -1;
    }
    if (status != NULL) {
        /* What the shell would put in $?. */
        *status = WIFSIGNALED(wstatus) ? 128 + WTERMSIG(wstatus) : WEXITSTATUS(wstatus);
    }
    return (ssize_t)total;
}
