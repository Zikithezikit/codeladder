#ifndef MAKE_DIRECTORIES_H
#define MAKE_DIRECTORIES_H

#include <sys/types.h>

/*
 * Create the directory at path and every missing directory above it, like
 * mkdir -p. "a/b/c" creates "a", then "a/b", then "a/b/c", skipping the
 * ones that already exist. Repeated and trailing slashes are allowed, and
 * path may be absolute or relative.
 *
 * Every directory created gets the given mode (the kernel applies the
 * umask, as for mkdir). Directories that already exist are left as they
 * are.
 *
 * Returns 0 on success, including when path already is a directory (or a
 * symbolic link to one). On failure returns -1 with errno set:
 *   EEXIST   path itself exists and is not a directory
 *   ENOTDIR  a component in the middle of path is not a directory
 *   ENOENT   path is the empty string
 * or the error of the first mkdir that failed with something other than
 * EEXIST (EACCES, ENOSPC, ...); the remaining components are not tried.
 * Directories created before the failure are not removed.
 */
int make_directories(const char *path, mode_t mode);

#endif
