#ifndef REMOVE_TREE_H
#define REMOVE_TREE_H

/*
 * Delete path and, if it is a directory, everything inside it, like rm -r.
 *
 * Symbolic links are never followed: a link (to a file or to a directory)
 * is removed itself and whatever it points to is left alone. Files, links,
 * FIFOs and empty directories are all fine.
 *
 * Returns 0 on success. On failure returns -1 and leaves errno set by the
 * system call that failed (ENOENT if path does not exist, ENOTDIR,
 * EACCES, ...); removal stops at the first error, so part of the tree may
 * already be gone. No file descriptor stays open and nothing is leaked.
 */
int remove_tree(const char *path);

#endif
