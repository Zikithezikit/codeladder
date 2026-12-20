#include <errno.h>
#include <poll.h>
#include <time.h>
#include <unistd.h>

#include "read_with_timeout.h"

ssize_t read_with_timeout(int fd, void *buf, size_t count, int timeout_ms) {
    /* Write your solution here. */
    (void)fd;
    (void)buf;
    (void)count;
    (void)timeout_ms;
    return -1;
}
