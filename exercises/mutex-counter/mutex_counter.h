#ifndef MUTEX_COUNTER_H
#define MUTEX_COUNTER_H

#include <pthread.h>
#include <stddef.h>

#define BANK_MAX_ACCOUNTS 16

/*
 * A tiny bank shared by several threads. Every read or write of balance
 * happens with lock held.
 */
struct bank {
    pthread_mutex_t lock;            /* protects balance */
    size_t naccounts;                /* set by bank_init, never changes */
    long balance[BANK_MAX_ACCOUNTS]; /* accounts 0 .. naccounts - 1 */
};

/*
 * Initialize the mutex and open naccounts accounts, each holding
 * initial_balance.
 *
 * Returns 0 on success. On failure returns -1 with errno set: EINVAL if
 * naccounts is 0 or more than BANK_MAX_ACCOUNTS, or if initial_balance is
 * negative; otherwise the error number pthread_mutex_init returned.
 */
int bank_init(struct bank *bank, size_t naccounts, long initial_balance);

/*
 * Move amount from account from to account to, as one step that no other
 * thread can observe half done.
 *
 * Returns 0 when the money was moved, and 1 when the source account holds
 * less than amount (then nothing changes). Returns -1 with errno set to
 * EINVAL if an account number is out of range, if from == to, or if amount
 * is not positive.
 */
int bank_transfer(struct bank *bank, size_t from, size_t to, long amount);

/*
 * Return the sum of all balances, read as one consistent snapshot.
 */
long bank_total(struct bank *bank);

#endif
