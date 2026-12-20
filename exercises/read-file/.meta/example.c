#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <unistd.h>

#include "read_file.h"

char *read_file(const char *path, size_t *length) {
    size_t len = 0, cap = 4096;
    char *buf, *bigger;
    int fd, saved;
    ssize_t n;

    fd = open(path, O_RDONLY);
    if (fd == -1) {
        return NULL;
    }
    buf = malloc(cap);
    if (buf == NULL) {
        goto fail;
    }

    for (;;) {
        /* Keep room for at least one more byte plus the final '\0'. */
        if (cap - len < 2) {
            bigger = realloc(buf, cap * 2);
            if (bigger == NULL) {
                goto fail;
            }
            buf = bigger;
            cap *= 2;
        }
        n = read(fd, buf + len, cap - len - 1);
        if (n == 0) {
            break; /* end of file */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            goto fail;
        }
        len += (size_t)n;
    }

    if (close(fd) == -1) {
        saved = errno;
        free(buf);
        errno = saved;
        return NULL;
    }
    buf[len] = '\0';
    *length = len;
    return buf;

fail:
    saved = errno;
    free(buf);
    close(fd);
    errno = saved;
    return NULL;
}
