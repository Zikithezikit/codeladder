#include <errno.h>
#include <pthread.h>

#include "mutex_counter.h"

int bank_init(struct bank *bank, size_t naccounts, long initial_balance) {
    /* Write your solution here. */
    (void)bank;
    (void)naccounts;
    (void)initial_balance;
    return -1;
}

int bank_transfer(struct bank *bank, size_t from, size_t to, long amount) {
    /* Write your solution here. */
    (void)bank;
    (void)from;
    (void)to;
    (void)amount;
    return -1;
}

long bank_total(struct bank *bank) {
    /* Write your solution here. */
    (void)bank;
    return -1;
}
