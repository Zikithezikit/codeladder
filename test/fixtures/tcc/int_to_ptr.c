#include <stdlib.h>
int f(void) {
    char *p;
    int n = 5;
    p = n;
    int *q = 7;
    return *p + *q;
}
