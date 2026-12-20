#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "remove_tree.h"

/* Empty the directory at path (which lstat says is a real directory). */
static int remove_contents(const char *path) {
    DIR *dir;
    struct dirent *ent;
    int saved;

    dir = opendir(path);
    if (dir == NULL) {
        return -1;
    }
    for (;;) {
        char *child;
        size_t len;
        int r;

        errno = 0;
        ent = readdir(dir);
        if (ent == NULL) {
            if (errno != 0) {
                goto fail;
            }
            break;
        }
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
            continue;
        }
        len = strlen(path) + 1 + strlen(ent->d_name) + 1;
        child = malloc(len);
        if (child == NULL) {
            goto fail;
        }
        snprintf(child, len, "%s/%s", path, ent->d_name);
        r = remove_tree(child);
        free(child);
        if (r == -1) {
            goto fail;
        }
    }
    return closedir(dir);

fail:
    saved = errno;
    closedir(dir);
    errno = saved;
    return -1;
}

int remove_tree(const char *path) {
    struct stat st;

    /* lstat, not stat: a symbolic link must be seen as a link, not as the
     * directory it may point to. */
    if (lstat(path, &st) == -1) {
        return -1;
    }
    if (!S_ISDIR(st.st_mode)) {
        return unlink(path);
    }
    if (remove_contents(path) == -1) {
        return -1;
    }
    return rmdir(path);
}
