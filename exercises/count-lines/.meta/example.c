#include <ctype.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include "count_lines.h"

int count_fd(int fd, struct counts *counts) {
    struct counts c = {0, 0, 0};
    char buf[4096];
    int in_word = 0;   /* carried from one read to the next */
    char last = '\n';  /* the last byte seen; '\n' so an empty input has 0 lines */
    ssize_t n, i;

    for (;;) {
        n = read(fd, buf, sizeof buf);
        if (n == 0) {
            break;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        c.bytes += (size_t)n;
        for (i = 0; i < n; ++i) {
            unsigned char ch = (unsigned char)buf[i];
            if (ch == '\n') {
                c.lines++;
            }
            if (isspace(ch)) {
                in_word = 0;
            } else if (!in_word) {
                in_word = 1;
                c.words++;
            }
        }
        last = buf[n - 1];
    }
    if (last != '\n') {
        c.lines++; /* the last line has no '\n' of its own */
    }
    *counts = c;
    return 0;
}

int count_file(const char *path, struct counts *counts) {
    int fd, saved;

    fd = open(path, O_RDONLY);
    if (fd == -1) {
        return -1;
    }
    if (count_fd(fd, counts) == -1) {
        saved = errno;
        close(fd);
        errno = saved;
        return -1;
    }
    return close(fd);
}
