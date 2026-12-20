#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include "file_offsets.h"

int write_record(int fd, off_t index, const char *record) {
    off_t offset = index * RECORD_SIZE;
    size_t done = 0;

    while (done < RECORD_SIZE) {
        ssize_t n = pwrite(fd, record + done, RECORD_SIZE - done, offset + (off_t)done);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        done += (size_t)n;
    }
    return 0;
}

int read_record(int fd, off_t index, char *record) {
    off_t offset = index * RECORD_SIZE;
    size_t done = 0;

    while (done < RECORD_SIZE) {
        ssize_t n = pread(fd, record + done, RECORD_SIZE - done, offset + (off_t)done);
        if (n == 0) {
            return 0; /* the file ends before this record does */
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        done += (size_t)n;
    }
    return 1;
}

off_t count_records(int fd) {
    off_t here, end;

    here = lseek(fd, 0, SEEK_CUR);
    if (here == -1) {
        return -1;
    }
    end = lseek(fd, 0, SEEK_END);
    if (end == -1) {
        return -1;
    }
    if (lseek(fd, here, SEEK_SET) == -1) {
        return -1;
    }
    return end / RECORD_SIZE;
}
