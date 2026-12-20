#include <arpa/inet.h>
#include <errno.h>
#include <netinet/in.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "tcp_echo.h"

int tcp_listen(uint16_t port, uint16_t *bound_port) {
    /* Write your solution here. */
    (void)port;
    (void)bound_port;
    return -1;
}

int tcp_connect(uint16_t port) {
    /* Write your solution here. */
    (void)port;
    return -1;
}

int tcp_echo_one(int listen_fd) {
    /* Write your solution here. */
    (void)listen_fd;
    return -1;
}
