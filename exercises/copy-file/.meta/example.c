#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include "copy_file.h"

/* Write all len bytes, retrying after partial writes and interruptions. */
static int write_all(int fd, const char *buf, size_t len) {
    while (len > 0) {
        ssize_t n = write(fd, buf, len);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        buf += n;
        len -= (size_t)n;
    }
    return 0;
}

int copy_file(const char *src, const char *dst) {
    char buf[4096];
    int in, out, saved;
    ssize_t n;

    in = open(src, O_RDONLY);
    if (in == -1) {
        return -1;
    }
    out = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (out == -1) {
        saved = errno;
        close(in);
        errno = saved;
        return -1;
    }

    while ((n = read(in, buf, sizeof buf)) != 0) {
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            goto fail;
        }
        if (write_all(out, buf, (size_t)n) == -1) {
            goto fail;
        }
    }

    close(in);
    if (close(out) == -1) {
        return -1;
    }
    return 0;

fail:
    saved = errno;
    close(in);
    close(out);
    errno = saved;
    return -1;
}
