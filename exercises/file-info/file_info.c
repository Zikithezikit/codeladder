#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "file_info.h"

int file_info(const char *path, int follow_links, struct file_info *info) {
    /* Write your solution here. */
    (void)path;
    (void)follow_links;
    (void)info;
    return -1;
}

int file_info_fd(int fd, struct file_info *info) {
    /* Write your solution here. */
    (void)fd;
    (void)info;
    return -1;
}
