#include <unistd.h>

#include "copy_file.h"

int copy_file(const char *src, const char *dst) {
    char buf[4096];
    ssize_t n;
    int in = open(src, 0);
    int out = open(dst, 01 | 0100 | 01000, 0644);
    if (in == -1 || out == -1) return -1;
    while ((n = read(in, buf, sizeof buf)) > 0)
        write(out, buf, n);
    close(in);
    return 0;
}
