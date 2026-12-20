#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "explain_errno.h"

int try_open(const char *path, int flags) {
    /* Write your solution here. */
    (void)path;
    (void)flags;
    return -1;
}

void print_error(const char *context) {
    /* Write your solution here. */
    (void)context;
}
