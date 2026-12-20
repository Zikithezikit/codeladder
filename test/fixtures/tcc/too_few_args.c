#include <unistd.h>
#include <fcntl.h>
int f(int fd, char *buf) {
    return (int)read(fd, buf);
}
