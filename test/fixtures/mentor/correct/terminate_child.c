/* Correct code: ask a child to stop, then force it. */
#include <errno.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

int terminate_child(pid_t pid, int grace_ms) {
    struct timespec tick = {0, 10 * 1000 * 1000};
    int status, waited = 0;
    pid_t r;

    if (pid <= 0) {
        errno = EINVAL;
        return -1;
    }
    if (kill(pid, SIGTERM) == -1) {
        return -1;
    }
    for (;;) {
        r = waitpid(pid, &status, WNOHANG);
        if (r == pid) {
            break;
        }
        if (r == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        if (waited >= grace_ms) {
            kill(pid, SIGKILL);
            while (waitpid(pid, &status, 0) == -1) {
                if (errno != EINTR) {
                    return -1;
                }
            }
            break;
        }
        nanosleep(&tick, NULL);
        waited += 10;
    }
    if (WIFSIGNALED(status)) {
        return 128 + WTERMSIG(status);
    }
    return WEXITSTATUS(status);
}
