/* A correct mutex-counter solution that checks the result of every lock call. */
#include <errno.h>
#include <pthread.h>
#include "mutex_counter.h"

int bank_init(struct bank *bank, size_t naccounts, long initial_balance) {
    int err;
    if (naccounts == 0 || naccounts > BANK_MAX_ACCOUNTS || initial_balance < 0) {
        errno = EINVAL;
        return -1;
    }
    if ((err = pthread_mutex_init(&bank->lock, NULL)) != 0) {
        errno = err;
        return -1;
    }
    bank->naccounts = naccounts;
    for (size_t i = 0; i < naccounts; i++)
        bank->balance[i] = initial_balance;
    return 0;
}

int bank_transfer(struct bank *bank, size_t from, size_t to, long amount) {
    int err, rc;
    if (from >= bank->naccounts || to >= bank->naccounts || from == to || amount <= 0) {
        errno = EINVAL;
        return -1;
    }
    err = pthread_mutex_lock(&bank->lock);
    if (err != 0) {
        errno = err;
        return -1;
    }
    rc = bank->balance[from] < amount;
    if (!rc) {
        bank->balance[from] -= amount;
        bank->balance[to] += amount;
    }
    pthread_mutex_unlock(&bank->lock);
    return rc;
}

long bank_total(struct bank *bank) {
    long total = 0;
    if (pthread_mutex_lock(&bank->lock) != 0)
        return -1;
    for (size_t i = 0; i < bank->naccounts; i++)
        total += bank->balance[i];
    pthread_mutex_unlock(&bank->lock);
    return total;
}
