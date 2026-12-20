#include <errno.h>
#include <unistd.h>

#include "write_all.h"

int write_all(int fd, const void *buf, size_t count) {
    const char *p = buf;

    while (count > 0) {
        ssize_t n = write(fd, p, count);
        if (n == -1) {
            if (errno == EINTR) {
                continue; /* interrupted before writing anything */
            }
            return -1;
        }
        p += n; /* a partial write: go on with the rest */
        count -= (size_t)n;
    }
    return 0;
}

ssize_t read_exactly(int fd, void *buf, size_t count) {
    char *p = buf;
    size_t done = 0;

    while (done < count) {
        ssize_t n = read(fd, p + done, count - done);
        if (n == 0) {
            break; /* end of file */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        done += (size_t)n;
    }
    return (ssize_t)done;
}
