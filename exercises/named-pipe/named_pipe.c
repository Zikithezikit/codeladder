#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "named_pipe.h"

int make_fifo(const char *path) {
    /* Write your solution here. */
    (void)path;
    return -1;
}

int fifo_send(const char *path, const char *msg, size_t len) {
    /* Write your solution here. */
    (void)path;
    (void)msg;
    (void)len;
    return -1;
}

ssize_t fifo_receive(const char *path, char *buf, size_t size) {
    /* Write your solution here. */
    (void)path;
    (void)buf;
    (void)size;
    return -1;
}
