#include <dirent.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>

#include "list_directory.h"

static int compare_names(const void *a, const void *b) {
    return strcmp(*(char *const *)a, *(char *const *)b);
}

void free_names(char **names) {
    size_t i;
    if (names == NULL) {
        return;
    }
    for (i = 0; names[i] != NULL; ++i) {
        free(names[i]);
    }
    free(names);
}

int list_directory(const char *path, char ***names) {
    DIR *dir;
    struct dirent *ent;
    char **list;
    size_t count = 0, cap = 16;
    int saved;

    dir = opendir(path);
    if (dir == NULL) {
        return -1;
    }
    list = malloc(cap * sizeof *list);
    if (list == NULL) {
        goto fail;
    }
    list[0] = NULL;

    for (;;) {
        /* readdir returns NULL both at the end and on error: errno tells them apart. */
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
        if (count + 1 == cap) { /* keep room for the final NULL */
            char **bigger = realloc(list, 2 * cap * sizeof *list);
            if (bigger == NULL) {
                goto fail;
            }
            list = bigger;
            cap *= 2;
        }
        /* d_name lives in the DIR's buffer: copy it before the next readdir. */
        list[count] = strdup(ent->d_name);
        if (list[count] == NULL) {
            goto fail;
        }
        list[++count] = NULL;
    }

    if (closedir(dir) == -1) {
        dir = NULL;
        goto fail;
    }
    qsort(list, count, sizeof *list, compare_names);
    *names = list;
    return (int)count;

fail:
    saved = errno;
    free_names(list);
    if (dir != NULL) {
        closedir(dir);
    }
    errno = saved;
    return -1;
}
