#include <sys/stat.h>
int f(struct stat *st) {
    return (int)st.st_size;
}
