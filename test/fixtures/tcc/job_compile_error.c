#include <unistd.h>

#include "copy_file.h"

int copy_file(const char *src, const char *dst) {
    char buf[4096];
    ssize_t n;
    int in = open(src, O_RDONLY);
    int out = open(dst, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    while ((n = read(in, buf, sizeof buf)) > 0)
        write(out, buf, n);
    close(in);
    close(out);
    return 0;
}
