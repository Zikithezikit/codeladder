/* Correct code: one argument struct per thread, every thread joined. */
#include <errno.h>
#include <pthread.h>
#include <stddef.h>

struct part {
    const long *values;
    size_t count;
    long sum;
};

static void *sum_part(void *arg) {
    struct part *p = arg;
    size_t i;
    p->sum = 0;
    for (i = 0; i < p->count; i++) {
        p->sum += p->values[i];
    }
    return NULL;
}

int parallel_sum(const long *values, size_t n, int nthreads, long *result) {
    pthread_t threads[16];
    struct part parts[16];
    int i, started, err = 0;
    size_t chunk;

    if (nthreads < 1 || nthreads > 16) {
        errno = EINVAL;
        return -1;
    }
    chunk = n / (size_t)nthreads;
    for (started = 0; started < nthreads; started++) {
        parts[started].values = values + (size_t)started * chunk;
        parts[started].count = started == nthreads - 1 ? n - (size_t)started * chunk : chunk;
        err = pthread_create(&threads[started], NULL, sum_part, &parts[started]);
        if (err != 0) {
            break;
        }
    }
    *result = 0;
    for (i = 0; i < started; i++) {
        pthread_join(threads[i], NULL);
        *result += parts[i].sum;
    }
    if (err != 0) {
        errno = err;
        return -1;
    }
    return 0;
}
