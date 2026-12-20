#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>

#include "wait_for_child.h"

/* Turn a wait status into an exit code the way the shell does. */
static int status_to_result(int status) {
    if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
    }
    return 128 + WTERMSIG(status);
}

int wait_for_child(pid_t pid) {
    int status;
    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    return status_to_result(status);
}

int poll_child(pid_t pid, int *result) {
    int status;
    pid_t r;
    do {
        r = waitpid(pid, &status, WNOHANG);
    } while (r == -1 && errno == EINTR);
    if (r == -1) {
        return -1;
    }
    if (r == 0) {
        return 0; /* still running */
    }
    *result = status_to_result(status);
    return 1;
}
