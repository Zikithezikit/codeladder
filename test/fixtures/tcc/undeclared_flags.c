#include <unistd.h>

int f(void) {
    int flags = O_RDONLY;
    return flags;
}

int g(int r) {
    if (r == -1 && errno == EINTR) return 1;
    return 0;
}
