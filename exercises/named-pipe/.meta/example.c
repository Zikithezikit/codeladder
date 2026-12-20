#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "named_pipe.h"

int make_fifo(const char *path) {
    struct stat st;

    if (mkfifo(path, 0600) == 0) {
        return 0;
    }
    if (errno != EEXIST) {
        return -1;
    }
    /* Something is already there: fine if it is a FIFO (the other side may
     * have created it first), an error if it is anything else. */
    if (stat(path, &st) == -1) {
        return -1;
    }
    if (!S_ISFIFO(st.st_mode)) {
        errno = EEXIST;
        return -1;
    }
    return 0;
}

int fifo_send(const char *path, const char *msg, size_t len) {
    int fd, saved;

    if (make_fifo(path) == -1) {
        return -1;
    }
    /* Blocks until some process opens the FIFO for reading. */
    do {
        fd = open(path, O_WRONLY);
    } while (fd == -1 && errno == EINTR);
    if (fd == -1) {
        return -1;
    }
    while (len > 0) {
        ssize_t n = write(fd, msg, len);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            close(fd);
            errno = saved;
            return -1;
        }
        msg += n;
        len -= (size_t)n;
    }
    /* Closing the last write end is what the reader sees as end of file. */
    return close(fd);
}

ssize_t fifo_receive(const char *path, char *buf, size_t size) {
    size_t total = 0;
    int fd, saved;

    if (make_fifo(path) == -1) {
        return -1;
    }
    /* Blocks until some process opens the FIFO for writing. */
    do {
        fd = open(path, O_RDONLY);
    } while (fd == -1 && errno == EINTR);
    if (fd == -1) {
        return -1;
    }
    while (total < size) {
        ssize_t n = read(fd, buf + total, size - total);
        if (n == 0) {
            break; /* every writer has closed the FIFO */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            close(fd);
            errno = saved;
            return -1;
        }
        total += (size_t)n;
    }
    close(fd);
    return (ssize_t)total;
}
