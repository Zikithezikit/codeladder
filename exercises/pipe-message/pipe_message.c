#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "pipe_message.h"

int send_to_child(const char *msg, size_t len, int (*reader)(int fd)) {
    /* Write your solution here. */
    (void)msg;
    (void)len;
    (void)reader;
    return -1;
}
