#include <unistd.h>
int f(int fd, int n) {
    return (int)write(fd, n, 4);
}
