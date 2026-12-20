#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

#include "redirect_stdout.h"

int redirect_stdout(const char *path, void (*callback)(void *arg), void *arg) {
    /* Write your solution here. */
    (void)path;
    (void)callback;
    (void)arg;
    return -1;
}
