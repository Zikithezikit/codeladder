/* Correct code: a read() bounded by alarm(), with the old action restored. */
#include <errno.h>
#include <signal.h>
#include <unistd.h>

static void on_alarm(int sig) {
    (void)sig; /* only interrupts the read */
}

ssize_t read_with_timeout(int fd, char *buf, size_t size, unsigned seconds) {
    struct sigaction sa = {0}, old;
    ssize_t n;
    int saved;

    sa.sa_handler = on_alarm;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* no SA_RESTART: the read must be interrupted */
    if (sigaction(SIGALRM, &sa, &old) == -1) {
        return -1;
    }
    alarm(seconds);
    n = read(fd, buf, size);
    saved = errno;
    alarm(0);
    sigaction(SIGALRM, &old, NULL);
    if (n == -1 && saved == EINTR) {
        errno = ETIMEDOUT;
        return -1;
    }
    errno = saved;
    return n;
}
