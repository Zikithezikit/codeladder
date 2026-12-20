#include <unistd.h>

int g(int r) {
    if (r == -1 && errno == 4) return 1;
    return 0;
}
