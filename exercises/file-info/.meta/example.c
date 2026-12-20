#include <sys/stat.h>
#include <sys/types.h>
#include <unistd.h>

#include "file_info.h"

static enum file_kind kind_of(mode_t mode) {
    if (S_ISREG(mode)) {
        return KIND_REGULAR;
    }
    if (S_ISDIR(mode)) {
        return KIND_DIRECTORY;
    }
    if (S_ISLNK(mode)) {
        return KIND_SYMLINK;
    }
    if (S_ISFIFO(mode)) {
        return KIND_FIFO;
    }
    return KIND_OTHER;
}

static void fill(const struct stat *st, struct file_info *info) {
    info->kind = kind_of(st->st_mode);
    info->size = (long long)st->st_size;
    info->permissions = (unsigned int)(st->st_mode & 07777);
    info->links = (unsigned long)st->st_nlink;
}

int file_info(const char *path, int follow_links, struct file_info *info) {
    struct stat st;
    int r = follow_links ? stat(path, &st) : lstat(path, &st);
    if (r == -1) {
        return -1;
    }
    fill(&st, info);
    return 0;
}

int file_info_fd(int fd, struct file_info *info) {
    struct stat st;
    if (fstat(fd, &st) == -1) {
        return -1;
    }
    fill(&st, info);
    return 0;
}
