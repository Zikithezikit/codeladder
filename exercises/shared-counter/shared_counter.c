#include <errno.h>
#include <semaphore.h>
#include <stddef.h>
#include <sys/mman.h>

#include "shared_counter.h"

struct counter *counter_create(void) {
    /* Write your solution here. */
    return NULL;
}

int counter_add(struct counter *c, long delta) {
    /* Write your solution here. */
    (void)c;
    (void)delta;
    return -1;
}

int counter_destroy(struct counter *c) {
    /* Write your solution here. */
    (void)c;
    return -1;
}
