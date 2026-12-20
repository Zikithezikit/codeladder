#include <errno.h>
#include <stdlib.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "reap_children.h"

int run_children(int n, int (*work)(int index), int codes[]) {
    pid_t *pids;
    int started, running, fork_errno = 0;

    if (n <= 0) {
        return 0;
    }
    pids = malloc((size_t)n * sizeof *pids);
    if (pids == NULL) {
        return -1;
    }

    /* Start them all first, so they run at the same time. */
    for (started = 0; started < n; ++started) {
        pid_t pid = fork();
        if (pid == -1) {
            fork_errno = errno;
            break;
        }
        if (pid == 0) {
            _exit(work(started));
        }
        pids[started] = pid;
    }

    /* Then reap whichever child ends next, and find its index by its pid. */
    for (running = started; running > 0;) {
        int status, i;
        pid_t pid = waitpid(-1, &status, 0);
        if (pid == -1) {
            if (errno == EINTR) {
                continue;
            }
            break; /* ECHILD: nothing left to wait for */
        }
        for (i = 0; i < started; ++i) {
            if (pids[i] == pid) {
                codes[i] = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
                --running;
                break;
            }
        }
    }

    free(pids);
    if (fork_errno != 0) {
        errno = fork_errno;
        return -1;
    }
    return 0;
}
