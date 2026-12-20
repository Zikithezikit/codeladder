#ifndef READ_FILE_H
#define READ_FILE_H

#include <stddef.h>

/*
 * Read the whole file at path into memory.
 *
 * Returns a buffer allocated with malloc that holds the file's contents
 * followed by one extra '\0' byte, and stores the number of bytes read (not
 * counting that '\0') in *length. The caller frees the buffer. An empty file
 * gives an empty string and a length of 0.
 *
 * On failure returns NULL and leaves errno set by the call that failed.
 */
char *read_file(const char *path, size_t *length);

#endif
