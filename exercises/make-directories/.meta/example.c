#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>

#include "make_directories.h"

int make_directories(const char *path, mode_t mode) {
    struct stat st;
    char *copy, *p;
    int saved;

    if (path[0] == '\0') {
        errno = ENOENT;
        return -1;
    }
    copy = strdup(path);
    if (copy == NULL) {
        return -1;
    }

    /* Walk the path; at each '/' (and at the end) cut it there and create
     * that prefix. Start at copy + 1 so an absolute path does not try "". */
    for (p = copy + 1;; ++p) {
        char c = *p;
        if (c != '/' && c != '\0') {
            continue;
        }
        *p = '\0';
        if (mkdir(copy, mode) == -1) {
            if (errno != EEXIST) {
                goto fail;
            }
            /* Something already has that name. In the middle of the path a
             * non-directory makes the next mkdir fail with ENOTDIR, so only
             * the last component needs checking. */
            if (c == '\0' && (stat(copy, &st) == -1 || !S_ISDIR(st.st_mode))) {
                errno = EEXIST;
                goto fail;
            }
        }
        if (c == '\0') {
            break;
        }
        *p = c;
    }
    free(copy);
    return 0;

fail:
    saved = errno;
    free(copy);
    errno = saved;
    return -1;
}
