#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "append_log.h"

int open_log(const char *path) {
    return open(path, O_WRONLY | O_APPEND | O_CREAT, 0644);
}

int log_line(int fd, const char *line) {
    size_t len = strlen(line);
    char *buf;
    const char *p;
    int saved;

    if (memchr(line, '\n', len) != NULL) {
        errno = EINVAL;
        return -1;
    }

    /* Build "line\n" so it goes out in one write(): with O_APPEND, the
     * kernel then places the whole line at the end of the file at once. */
    buf = malloc(len + 1);
    if (buf == NULL) {
        return -1;
    }
    memcpy(buf, line, len);
    buf[len++] = '\n';

    p = buf;
    while (len > 0) {
        ssize_t n = write(fd, p, len);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            free(buf);
            errno = saved;
            return -1;
        }
        p += n;
        len -= (size_t)n;
    }
    free(buf);
    return 0;
}
