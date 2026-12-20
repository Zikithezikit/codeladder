#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include "file_offsets.h"

int write_record(int fd, off_t index, const char *record) {
    /* Write your solution here. */
    (void)fd;
    (void)index;
    (void)record;
    return -1;
}

int read_record(int fd, off_t index, char *record) {
    /* Write your solution here. */
    (void)fd;
    (void)index;
    (void)record;
    return -1;
}

off_t count_records(int fd) {
    /* Write your solution here. */
    (void)fd;
    return -1;
}
