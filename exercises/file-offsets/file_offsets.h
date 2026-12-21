#ifndef FILE_OFFSETS_H
#define FILE_OFFSETS_H

#include <sys/types.h>

/* A record file is an array of fixed-size records: record i occupies bytes
 * i * RECORD_SIZE up to (i + 1) * RECORD_SIZE - 1. */
#define RECORD_SIZE 32

/*
 * Write the RECORD_SIZE bytes at record to record number index of the file
 * open on fd, without changing fd's file offset. Writing past the end of
 * the file extends it; the gap reads back as zero bytes.
 *
 * Returns 0 on success, -1 with errno set on failure (for example ESPIPE
 * if fd cannot seek, EINVAL if index is negative).
 */
int write_record(int fd, off_t index, const char *record);

/*
 * Read record number index of the file open on fd into the RECORD_SIZE
 * bytes at record, without changing fd's file offset.
 *
 * Returns 1 if a whole record was read, 0 if the file ends before the end
 * of that record, and -1 with errno set on failure (for example ESPIPE if
 * fd cannot seek, EINVAL if index is negative).
 */
int read_record(int fd, off_t index, char *record);

/*
 * Return the number of whole records in the file open on fd (a partial
 * record at the end does not count), leaving fd's file offset where it was.
 *
 * On failure returns -1 with errno set (ESPIPE if fd cannot seek).
 */
off_t count_records(int fd);

#endif
