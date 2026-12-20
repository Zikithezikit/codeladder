#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

#include "explain_errno.h"

int try_open(const char *path, int flags) {
    int fd = open(path, flags, 0644);
    if (fd == -1) {
        return errno; /* read it right away, before any other call */
    }
    close(fd);
    return 0;
}

void print_error(const char *context) {
    int saved = errno; /* save it first: the calls below may change it */

    if (context != NULL && context[0] != '\0') {
        fprintf(stderr, "%s: %s\n", context, strerror(saved));
    } else {
        fprintf(stderr, "%s\n", strerror(saved));
    }
    errno = saved;
}
