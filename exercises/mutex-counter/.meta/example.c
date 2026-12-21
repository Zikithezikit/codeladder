#include <errno.h>
#include <pthread.h>

#include "mutex_counter.h"

int bank_init(struct bank *bank, size_t naccounts, long initial_balance) {
    size_t i;
    int err;

    if (naccounts == 0 || naccounts > BANK_MAX_ACCOUNTS || initial_balance < 0) {
        errno = EINVAL;
        return -1;
    }
    /* pthread functions return an error number instead of setting errno. */
    err = pthread_mutex_init(&bank->lock, NULL);
    if (err != 0) {
        errno = err;
        return -1;
    }
    /* No other thread can see the bank yet, so no lock is needed here. */
    bank->naccounts = naccounts;
    for (i = 0; i < naccounts; ++i) {
        bank->balance[i] = initial_balance;
    }
    return 0;
}

int bank_transfer(struct bank *bank, size_t from, size_t to, long amount) {
    int result;

    /* naccounts never changes after bank_init: no lock needed to read it. */
    if (from >= bank->naccounts || to >= bank->naccounts || from == to || amount <= 0) {
        errno = EINVAL;
        return -1;
    }

    /* Locking a normal, initialized mutex cannot fail. */
    pthread_mutex_lock(&bank->lock);
    /* The check and the update happen under the same lock. Checking first
     * and locking afterwards would let two threads both see enough money
     * and both take it. */
    if (bank->balance[from] < amount) {
        result = 1; /* refused: not enough money */
    } else {
        bank->balance[from] -= amount;
        bank->balance[to] += amount;
        result = 0;
    }
    pthread_mutex_unlock(&bank->lock); /* on every path out */
    return result;
}

long bank_total(struct bank *bank) {
    long total = 0;
    size_t i;

    pthread_mutex_lock(&bank->lock);
    for (i = 0; i < bank->naccounts; ++i) {
        total += bank->balance[i];
    }
    pthread_mutex_unlock(&bank->lock);
    return total;
}
