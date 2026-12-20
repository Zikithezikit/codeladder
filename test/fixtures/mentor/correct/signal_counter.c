/* Correct code: counting signals with sigaction and a volatile flag. */
#include <errno.h>
#include <signal.h>
#include <string.h>
#include <unistd.h>

static volatile sig_atomic_t count;
static volatile sig_atomic_t stop_requested;

static void on_signal(int sig) {
    int saved = errno; /* write() may change errno */
    (void)sig;
    count++;
    if (count >= 3) {
        stop_requested = 1;
    }
    write(STDERR_FILENO, "!", 1);
    errno = saved;
}

int install_counter(int sig) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_signal;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = SA_RESTART;
    if (sigaction(sig, &sa, NULL) == -1) {
        return -1;
    }
    return 0;
}

int signals_seen(void) {
    return (int)count;
}

int wait_for_three(void) {
    sigset_t block, old;
    sigemptyset(&block);
    sigaddset(&block, SIGUSR1);
    if (sigprocmask(SIG_BLOCK, &block, &old) == -1) {
        return -1;
    }
    while (!stop_requested) {
        sigsuspend(&old);
    }
    return sigprocmask(SIG_SETMASK, &old, NULL);
}

int ignore_sigpipe(void) {
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) {
        return -1;
    }
    return 0;
}
