#include <stdlib.h>
static void *work(void *a) { return a; }
int f(void) {
    unsigned long t;
    pthread_create(&t, 0, work, 0);
    pthread_join(t, 0);
    return 0;
}
