#include <errno.h>
#include <pthread.h>
#include <stdlib.h>

#include "parallel_sum.h"

/* Everything one thread needs, and the place for its result. Each thread
 * gets a pointer to its own struct, so no two threads write the same
 * memory and no lock is needed. */
struct part {
    const long *values;
    size_t begin, end; /* sum values[begin] .. values[end - 1] */
    long sum;
};

static void *sum_part(void *arg) {
    struct part *p = arg;
    long s = 0;
    size_t i;
    for (i = p->begin; i < p->end; ++i) {
        s += p->values[i];
    }
    p->sum = s;
    return NULL;
}

int parallel_sum(const long *values, size_t count, int nthreads, long *sum) {
    struct part *parts;
    pthread_t *threads;
    size_t base, extra, begin = 0;
    int i, started, err = 0;
    long total = 0;

    if (nthreads < 1) {
        errno = EINVAL;
        return -1;
    }
    parts = calloc((size_t)nthreads, sizeof *parts);
    threads = calloc((size_t)nthreads, sizeof *threads);
    if (parts == NULL || threads == NULL) {
        free(parts);
        free(threads);
        errno = ENOMEM;
        return -1;
    }

    /* The first count % nthreads parts get one extra element. */
    base = count / (size_t)nthreads;
    extra = count % (size_t)nthreads;
    for (started = 0; started < nthreads; ++started) {
        struct part *p = &parts[started];
        p->values = values;
        p->begin = begin;
        p->end = begin + base + ((size_t)started < extra ? 1 : 0);
        begin = p->end;
        /* pthread_create returns an error number; it does not set errno. */
        err = pthread_create(&threads[started], NULL, sum_part, p);
        if (err != 0) {
            break;
        }
    }

    /* Join every thread that was started, even when a later one failed. */
    for (i = 0; i < started; ++i) {
        pthread_join(threads[i], NULL);
        total += parts[i].sum;
    }
    free(threads);
    free(parts);
    if (err != 0) {
        errno = err;
        return -1;
    }
    *sum = total;
    return 0;
}
