#include <errno.h>
#include <semaphore.h>
#include <stddef.h>
#include <sys/mman.h>

#include "shared_counter.h"

struct counter *counter_create(void) {
    struct counter *c;
    int saved;

    /* MAP_SHARED: after fork, parent and children see the same pages.
     * MAP_ANONYMOUS: no file behind it; the memory starts zeroed. */
    c = mmap(NULL, sizeof *c, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (c == MAP_FAILED) {
        return NULL;
    }
    /* pshared = 1: the semaphore is used by several processes.
     * Initial value 1: the lock starts free. */
    if (sem_init(&c->lock, 1, 1) == -1) {
        saved = errno;
        munmap(c, sizeof *c);
        errno = saved;
        return NULL;
    }
    c->value = 0;
    return c;
}

int counter_add(struct counter *c, long delta) {
    /* Take the lock. A signal handler may interrupt the wait. */
    while (sem_wait(&c->lock) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    c->value += delta; /* load, add, store: never safe without the lock */
    return sem_post(&c->lock);
}

int counter_destroy(struct counter *c) {
    if (sem_destroy(&c->lock) == -1) {
        return -1;
    }
    return munmap(c, sizeof *c);
}
