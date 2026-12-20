#ifndef PARALLEL_SUM_H
#define PARALLEL_SUM_H

#include <stddef.h>

/*
 * Add up the count numbers in values using nthreads threads.
 *
 * The array is split into nthreads consecutive parts whose sizes differ by
 * at most one (some parts are empty when count < nthreads). Each part is
 * summed by its own thread, started with pthread_create, which stores its
 * result in a place of its own. After joining every thread, the partial
 * sums are added up and the total is stored in *sum.
 *
 * Returns 0 on success. On failure returns -1, leaves *sum unchanged and
 * sets errno: EINVAL if nthreads < 1, ENOMEM if memory runs out, or the
 * error number pthread_create returned (such as EAGAIN). Threads that were
 * started are always joined before returning.
 */
int parallel_sum(const long *values, size_t count, int nthreads, long *sum);

#endif
