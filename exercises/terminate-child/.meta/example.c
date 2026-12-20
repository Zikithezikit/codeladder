#include <errno.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "terminate_child.h"

static long long now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static void sleep_ms(long long ms) {
    struct timespec pause;
    pause.tv_sec = (time_t)(ms / 1000);
    pause.tv_nsec = (long)(ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL); /* an early wake-up is fine: the caller checks the clock */
}

/* waitpid, retried when a signal handler interrupts it. */
static pid_t wait_child(pid_t pid, int *status, int options) {
    pid_t r;
    do {
        r = waitpid(pid, status, options);
    } while (r == -1 && errno == EINTR);
    return r;
}

int terminate_child(pid_t pid, int grace_ms, int *status) {
    int st = 0, killed = 0;
    long long deadline;
    pid_t r;

    if (pid <= 0) {
        /* kill(0, ...) and kill(-1, ...) would signal whole groups of processes. */
        errno = EINVAL;
        return -1;
    }

    /* Only an unreaped child is safe to signal: once a child is reaped,
     * the kernel can give its pid to an unrelated process. This also
     * reaps a child that has already ended. */
    r = wait_child(pid, &st, WNOHANG);
    if (r == -1) {
        return -1;
    }
    if (r == 0) {
        if (kill(pid, SIGTERM) == -1) {
            return -1;
        }
        /* Check every 10 ms, until the child is gone or the grace period is over. */
        deadline = now_ms() + grace_ms;
        while ((r = wait_child(pid, &st, WNOHANG)) == 0) {
            long long left = deadline - now_ms();
            if (left <= 0) {
                break;
            }
            sleep_ms(left < 10 ? left : 10);
        }
        if (r == -1) {
            return -1;
        }
        if (r == 0) {
            /* Still running: SIGKILL cannot be caught, blocked or ignored. */
            if (kill(pid, SIGKILL) == -1 || wait_child(pid, &st, 0) == -1) {
                return -1;
            }
            killed = 1;
        }
    }

    if (status != NULL) {
        *status = st;
    }
    return killed;
}
