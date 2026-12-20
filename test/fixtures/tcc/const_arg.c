#include <string.h>
int f(const char *s) {
    char buf[8];
    strcpy(s, buf);
    return 0;
}
