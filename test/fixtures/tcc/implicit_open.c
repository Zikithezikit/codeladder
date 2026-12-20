#include <unistd.h>

int copy_file(const char *src, const char *dst) {
    int in = open(src, 0);
    (void)dst;
    return in;
}
