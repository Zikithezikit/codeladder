#include <errno.h>
#include <signal.h>
#include <string.h>

#include "signal_counter.h"

/* Changed by the handler, read by the rest of the program. volatile makes
 * the compiler read them from memory every time instead of keeping a copy
 * in a register; sig_atomic_t is a type a signal cannot interrupt halfway
 * through a read or a write. */
static volatile sig_atomic_t usr1_count;
static volatile sig_atomic_t usr2_count;

static struct sigaction old_usr1;
static struct sigaction old_usr2;

/* Runs in the middle of whatever the program was doing, so it does only
 * async-signal-safe work: it changes a counter. The kernel blocks the
 * signal being handled until the handler returns, so the increment cannot
 * be interrupted by another delivery of the same signal. */
static void count_signal(int sig) {
    if (sig == SIGUSR1) {
        usr1_count++;
    } else if (sig == SIGUSR2) {
        usr2_count++;
    }
}

int start_counting(void) {
    struct sigaction sa;
    int saved;

    memset(&sa, 0, sizeof sa);
    sa.sa_handler = count_signal;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = SA_RESTART;

    usr1_count = 0;
    usr2_count = 0;
    if (sigaction(SIGUSR1, &sa, &old_usr1) == -1) {
        return -1;
    }
    if (sigaction(SIGUSR2, &sa, &old_usr2) == -1) {
        saved = errno;
        sigaction(SIGUSR1, &old_usr1, NULL);
        errno = saved;
        return -1;
    }
    return 0;
}

int signal_count(int sig) {
    if (sig == SIGUSR1) {
        return usr1_count;
    }
    if (sig == SIGUSR2) {
        return usr2_count;
    }
    errno = EINVAL;
    return -1;
}

int stop_counting(void) {
    if (sigaction(SIGUSR1, &old_usr1, NULL) == -1) {
        return -1;
    }
    if (sigaction(SIGUSR2, &old_usr2, NULL) == -1) {
        return -1;
    }
    return 0;
}
