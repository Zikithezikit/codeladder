#include <pthread.h>
static int work(int a) { return a; }
int f(void) {
    pthread_t t;
    pthread_create(&t, NULL, work, NULL);
    return 0;
}
