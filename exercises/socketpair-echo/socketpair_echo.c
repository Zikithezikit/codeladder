#include <errno.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "socketpair_echo.h"

int echo_serve(int fd) {
    /* Write your solution here. */
    (void)fd;
    return -1;
}

ssize_t echo_through_child(const char *msg, size_t len, char *reply, size_t size) {
    /* Write your solution here. */
    (void)msg;
    (void)len;
    (void)reply;
    (void)size;
    return -1;
}
