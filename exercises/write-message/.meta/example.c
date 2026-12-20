#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <unistd.h>

#include "write_message.h"

int write_message(const char *path, const char *message) {
    size_t len = strlen(message);
    int fd, saved;

    fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd == -1) {
        return -1;
    }

    while (len > 0) {
        ssize_t n = write(fd, message, len);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            saved = errno;
            close(fd);
            errno = saved;
            return -1;
        }
        message += n;
        len -= (size_t)n;
    }

    if (close(fd) == -1) {
        return -1;
    }
    return 0;
}
