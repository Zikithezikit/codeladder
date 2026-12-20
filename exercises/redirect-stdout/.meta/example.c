#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

#include "redirect_stdout.h"

int redirect_stdout(const char *path, void (*callback)(void *arg), void *arg) {
    int fd, saved_stdout, flushed, err;

    /* Text printf has buffered so far belongs to the old stdout. */
    if (fflush(stdout) == EOF) {
        return -1;
    }

    fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd == -1) {
        return -1;
    }
    saved_stdout = dup(STDOUT_FILENO); /* keep the original stdout reachable */
    if (saved_stdout == -1) {
        err = errno;
        close(fd);
        errno = err;
        return -1;
    }
    if (dup2(fd, STDOUT_FILENO) == -1) {
        err = errno;
        close(fd);
        close(saved_stdout);
        errno = err;
        return -1;
    }
    close(fd); /* descriptor 1 now refers to the file; this copy is no longer needed */

    callback(arg);

    /* Push out what the callback printed while descriptor 1 is still the file. */
    flushed = fflush(stdout);
    err = errno;
    if (dup2(saved_stdout, STDOUT_FILENO) == -1) {
        err = errno;
        close(saved_stdout);
        errno = err;
        return -1;
    }
    close(saved_stdout);
    if (flushed == EOF) {
        errno = err;
        return -1;
    }
    return 0;
}
