#ifndef LIST_DIRECTORY_H
#define LIST_DIRECTORY_H

/*
 * List the names of the entries in the directory at path, like ls -a
 * without "." and "..".
 *
 * On success, *names is set to a malloc'd array of malloc'd strings, one
 * per entry, sorted in strcmp order and followed by a NULL pointer, and
 * the number of names is returned. An empty directory gives 0 and an
 * array holding just the NULL pointer. Free the result with free_names.
 *
 * On failure returns -1, leaves errno set by the call that failed and
 * leaves *names unchanged. Nothing is leaked and no descriptor stays open,
 * on success or failure.
 */
int list_directory(const char *path, char ***names);

/*
 * Free an array returned by list_directory: every string, then the array.
 * Does nothing when names is NULL.
 */
void free_names(char **names);

#endif
