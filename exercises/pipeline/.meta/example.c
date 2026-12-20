#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "pipeline.h"

/* Wait for pid, retrying if a signal interrupts the wait. */
static int wait_for(pid_t pid, int *status) {
    while (waitpid(pid, status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    return 0;
}

/* Fork a child that runs argv with one end of the pipe fds as its standard
 * input or output (target is STDIN_FILENO or STDOUT_FILENO). The child
 * closes both original pipe ends, so only the one it uses stays open. */
static pid_t start(char *const argv[], const int fds[2], int target) {
    pid_t pid = fork();
    if (pid == 0) {
        int end = target == STDIN_FILENO ? fds[0] : fds[1];
        if (end != target && dup2(end, target) == -1) {
            _exit(127);
        }
        if (fds[0] != target) {
            close(fds[0]);
        }
        if (fds[1] != target) {
            close(fds[1]);
        }
        execvp(argv[0], argv);
        _exit(127); /* only reached if exec failed */
    }
    return pid; /* the child's pid, or -1 if fork failed */
}

int run_pipeline(char *const cmd1[], char *const cmd2[]) {
    int fds[2], status1, status2, saved;
    pid_t pid1, pid2;

    if (pipe(fds) == -1) {
        return -1;
    }
    pid1 = start(cmd1, fds, STDOUT_FILENO);
    if (pid1 == -1) {
        saved = errno;
        close(fds[0]);
        close(fds[1]);
        errno = saved;
        return -1;
    }
    pid2 = start(cmd2, fds, STDIN_FILENO);
    saved = errno;

    /* The parent uses neither end. Its copies must go: the read end so that
     * cmd1 gets SIGPIPE if cmd2 stops reading, the write end so that cmd2
     * sees end of file when cmd1 is done. */
    close(fds[0]);
    close(fds[1]);

    if (pid2 == -1) {
        wait_for(pid1, &status1); /* cmd1 ends: nobody can read its output */
        errno = saved;
        return -1;
    }
    if (wait_for(pid1, &status1) == -1) {
        saved = errno;
        wait_for(pid2, &status2);
        errno = saved;
        return -1;
    }
    if (wait_for(pid2, &status2) == -1) {
        return -1;
    }
    /* Like $? in the shell, the pipeline's result is the last command's. */
    return WIFSIGNALED(status2) ? 128 + WTERMSIG(status2) : WEXITSTATUS(status2);
}
