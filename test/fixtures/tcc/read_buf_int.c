#include <unistd.h>
int f(int fd) {
    char c;
    return (int)read(fd, c, 1);
}
