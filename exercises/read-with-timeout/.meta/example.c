#include <errno.h>
#include <poll.h>
#include <time.h>
#include <unistd.h>

#include "read_with_timeout.h"

/* Milliseconds on a clock that never jumps, unlike the time of day. */
static long long now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

ssize_t read_with_timeout(int fd, void *buf, size_t count, int timeout_ms) {
    long long deadline = now_ms() + timeout_ms;
    int wait_ms = timeout_ms;
    ssize_t n;

    for (;;) {
        struct pollfd p;
        int ready;

        p.fd = fd;
        p.events = POLLIN;
        p.revents = 0;
        ready = poll(&p, 1, wait_ms);
        if (ready > 0) {
            /* Readable, at end of file (POLLHUP) or not open (POLLNVAL):
             * read() tells which. */
            break;
        }
        if (ready == 0) {
            errno = ETIMEDOUT;
            return -1;
        }
        if (errno != EINTR) {
            return -1;
        }
        /* Interrupted by a signal handler: wait for the time that is left. */
        if (timeout_ms >= 0) {
            long long left = deadline - now_ms();
            wait_ms = left > 0 ? (int)left : 0;
        }
    }

    do {
        n = read(fd, buf, count);
    } while (n == -1 && errno == EINTR);
    return n;
}
