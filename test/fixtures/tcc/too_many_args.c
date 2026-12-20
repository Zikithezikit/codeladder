#include <unistd.h>
int f(int fd) {
    return close(fd, 1);
}
