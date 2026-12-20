#ifndef SHARED_COUNTER_H
#define SHARED_COUNTER_H

#include <semaphore.h>

/*
 * A counter that several processes can update safely. It lives in memory
 * that stays shared between a process and the children it forks.
 */
struct counter {
    sem_t lock;  /* process-shared semaphore used as a lock: 1 = free, 0 = taken */
    long value;  /* protected by lock */
};

/*
 * Create a counter in a new shared anonymous mapping (mmap with
 * MAP_SHARED | MAP_ANONYMOUS), with value 0 and a process-shared lock that
 * is free (sem_init with pshared = 1 and value 1). Children forked after
 * this call share the counter with their parent.
 *
 * Returns the counter, or NULL with errno set on failure.
 */
struct counter *counter_create(void);

/*
 * Add delta (which may be negative) to the counter's value while holding
 * its lock, so that updates from different processes never get lost.
 *
 * Returns 0 on success, -1 with errno set on failure.
 */
int counter_add(struct counter *c, long delta);

/*
 * Destroy the lock and unmap the counter. Call it once, when no other
 * process uses the counter any more.
 *
 * Returns 0 on success, -1 with errno set on failure.
 */
int counter_destroy(struct counter *c);

#endif
