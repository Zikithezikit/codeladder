#include <sys/socket.h>
int f(void) {
    struct sockaddr_in addr;
    addr.sin_port = 0;
    return 0;
}
