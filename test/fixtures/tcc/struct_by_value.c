#include <sys/stat.h>
int f(const char *path) {
    struct stat st;
    return stat(path, st);
}
