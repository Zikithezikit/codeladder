# Guard a Bank with a Mutex

Write a tiny bank whose accounts many threads use at the same time. Threads share all memory, so two of them can update the same balance at once and lose money. A mutex makes each transfer happen as one indivisible step.

## Instructions

```c
#define BANK_MAX_ACCOUNTS 16

struct bank {
    pthread_mutex_t lock;            /* protects balance */
    size_t naccounts;                /* set by bank_init, never changes */
    long balance[BANK_MAX_ACCOUNTS]; /* accounts 0 .. naccounts - 1 */
};

int bank_init(struct bank *bank, size_t naccounts, long initial_balance);
int bank_transfer(struct bank *bank, size_t from, size_t to, long amount);
long bank_total(struct bank *bank);
```

`bank_init` checks its arguments, initializes the mutex with `pthread_mutex_init(&bank->lock, NULL)`, sets `naccounts`, and puts `initial_balance` in each account. Return `0`, or `-1` with `errno` set: `EINVAL` if `naccounts` is `0` or more than `BANK_MAX_ACCOUNTS`, or if `initial_balance` is negative; otherwise the error number `pthread_mutex_init` returned.

`bank_transfer` moves `amount` from account `from` to account `to`:

- Return `-1` with `errno` set to `EINVAL` if `from` or `to` is not a valid account number, if `from == to`, or if `amount` is not positive.
- Lock the mutex. If `balance[from]` is less than `amount`, change nothing and return `1`. Otherwise subtract from one account, add to the other, and return `0`. Unlock before returning, on both paths.

`bank_total` locks the mutex, adds up all balances, unlocks, and returns the sum.

The tests check each function alone, then hold the lock themselves to check that `bank_transfer` and `bank_total` wait for it and that only one of two competing transfers of 60 out of 100 succeeds, run thousands of transfers from several threads and check the exact balances, and run an auditor thread that calls `bank_total` during the transfers: it must always see the same total.

## Things to know

- `balance[to] += amount` is a load, an add and a store. Two threads doing it at the same time can both load the old value, and one update is lost.
- A transfer changes two accounts. Between the two changes the bank holds the wrong total. The lock keeps any other thread (including `bank_total`) from seeing that moment.
- The balance check and the update must be under the **same** lock. If you check first and lock only for the update, two threads can both see enough money and both take it: a classic check-then-act race.
- Unlock on every path out of the locked section. A forgotten unlock on the "not enough money" path makes the next caller wait forever.
- The guest machine has a single CPU, so races show up rarely there. A missing lock is still a bug: the tests hold the lock themselves to check that your code waits for it.
- `pthread_mutex_*` functions return `0` or an error number; they do not set `errno`.

## Useful man pages

`man 3 pthread_mutex_init`, `man 3 pthread_mutex_lock`, `man 3 pthread_mutex_unlock`, `man 7 pthreads`
