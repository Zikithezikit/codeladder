#include <sys/stat.h>
int f(const char *path) {
    struct stat st;
    stat(path, &st);
    return (int)st->st_size;
}
