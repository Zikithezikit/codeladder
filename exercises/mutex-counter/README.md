# Guard a Bank with a Mutex

Write a tiny bank whose accounts many threads use at the same time. Threads share all memory, so two of them can update the same balance at once and lose money, unless a mutex makes each transfer one indivisible step.

## In this lesson

- Why two threads that change the same variable can lose an update
- The mutex: `pthread_mutex_init`, and its error-number convention
- Locking and unlocking around a critical section
- Holding one lock for a whole operation: invariants, readers, and check-then-act
- Unlocking on every path out

## Lost updates

In the previous lesson every thread wrote only its own struct, so nothing could collide. A bank is different: any thread may move money in or out of any account, so several threads change the same numbers.

The trouble is that `balance += amount` is one line of C but three steps for the CPU: load the value from memory, add, store it back. Nothing stops another thread from running between those steps. Here two threads deposit into an account that holds 100:

```flow
[memory: 100] --A loads--> [A: 100 + 30] --A stores--> [memory: 130]
[memory: 100] --B loads--> [B: 100 + 10] --B stores--> [memory: 110]
```

Both threads loaded 100 before either stored. The second store wins, and A's 30 is gone. This is a **race condition**: the result depends on how the threads happen to interleave. The C standard goes further and calls two unsynchronized accesses to the same variable, at least one a write, a **data race**, which is undefined behavior.

A stretch of code that touches shared data and must not run in two threads at once is a **critical section**. You need a way to let only one thread in at a time.

## The mutex

A mutex (from "mutual exclusion") is a lock that at most one thread holds at any moment. Its type is `pthread_mutex_t`, and it must be initialized before its first use:

```call
err = pthread_mutex_init(&m, NULL)
err: `0`, or an error number such as `ENOMEM`
&m: the mutex to set up
NULL: default attributes: a normal mutex
```

Note the result. Like `pthread_create`, the `pthread_mutex_*` functions do **not** report errors in `errno`. They return `0` on success or the error number itself. When your function promises the usual `-1` plus `errno`, copy that number into `errno` yourself.

A global or static mutex can also be set up without a call, as `pthread_mutex_t m = PTHREAD_MUTEX_INITIALIZER;`. When no thread will use a mutex again, and it is unlocked, `pthread_mutex_destroy(&m)` tears it down.

## Lock and unlock

```call
err = pthread_mutex_lock(&m)
err: `0` once this thread holds the mutex
&m: the mutex; waits until it is free, then holds it
```

```call
err = pthread_mutex_unlock(&m)
err: `0` on success
&m: a mutex this thread holds; one waiting thread may now take it
```

If the mutex is free, `pthread_mutex_lock` takes it and returns at once. If another thread holds it, the call sleeps until that thread unlocks. So the code between lock and unlock runs in one thread at a time:

```flow
[thread A] --lock: gets it--> {balance += 30} --unlock--> [A goes on]
[thread B] --lock: waits for A--> {balance += 10} --unlock--> [B goes on]
```

Now B loads only after A has stored, and both deposits count.

The mutex does not know what it protects. That is a rule you keep: every access to the shared data, reads included, happens with the lock held. One thread that skips the lock brings the race back for everybody.

## Demo: a shared counter

This program starts four threads that each add 1 to the same global counter a million times. Run it with the argument `nolock` to skip the mutex and watch updates disappear on a machine with several CPUs (the Linux in this page has one; see below).

```c tally.c
/* tally.c: four threads add 1 to one shared counter. */
#include <pthread.h>
#include <stdio.h>
#include <string.h>

#define NTHREADS 4
#define ROUNDS 1000000
#define TOTAL (NTHREADS * ROUNDS)

static long counter;           /* shared by every thread */
static pthread_mutex_t lock;   /* protects counter */
static int use_lock = 1;

static void *worker(void *arg) {
    (void)arg;
    for (int i = 0; i < ROUNDS; i++) {
        if (use_lock)
            pthread_mutex_lock(&lock);
        counter++;             /* load, add, store */
        if (use_lock)
            pthread_mutex_unlock(&lock);
    }
    return NULL;
}

int main(int argc, char *argv[]) {
    pthread_t t[NTHREADS];
    int err;

    if (argc > 1 && strcmp(argv[1], "nolock") == 0)
        use_lock = 0;
    err = pthread_mutex_init(&lock, NULL);
    if (err != 0) {
        fprintf(stderr, "tally: %s\n", strerror(err));
        return 1;
    }
    for (int i = 0; i < NTHREADS; i++)
        if (pthread_create(&t[i], NULL, worker, NULL) != 0)
            return 1;  /* also ends the started threads */
    for (int i = 0; i < NTHREADS; i++)
        pthread_join(t[i], NULL);
    pthread_mutex_destroy(&lock);
    printf("expected %d, got %ld\n", TOTAL, counter);
    return counter == TOTAL ? 0 : 1;
}
```

1. `counter` and `lock` are globals, so every thread sees the same ones. The comment on `lock` records the rule: it protects `counter`.
2. In `worker`, the critical section is the single line `counter++`. The lock is taken just before it and released just after, so other threads wait as briefly as possible.
3. `main` initializes the mutex before it starts any thread. The result of `pthread_mutex_init` is an error number, so it goes to `strerror` directly, not through `errno` and `perror`. If a thread cannot start, `main` returns 1, which also ends the threads that did start.
4. After `pthread_join` has returned for every worker, no other thread is running. `main` reads `counter` without the lock, and it is safe to destroy the mutex.
5. The exit status says whether the count came out right, so the shell can check it.

Compile it and run it with and without the lock:

```console
$ gcc -Wall -Wextra -pthread -o tally tally.c
$ ./tally
expected 4000000, got 4000000
$ echo $?
0
$ ./tally nolock
expected 4000000, got 1107226
$ echo $?
1
$ ./tally nolock
expected 4000000, got 1037209
```

Without the lock, most of the increments were lost, and the number changes from run to run. On a machine with several CPUs the threads really run at the same moment, so the race shows up at once. On a single CPU the threads take turns, and you may get the right total by luck. The Linux in this page has a single CPU (`nproc` prints `1`), so there `./tally nolock` almost always prints the right total: run the demo on your own machine (see "Work locally") to see the updates disappear. That luck is not correctness.

## One lock for the whole operation

A counter is one variable. A bank transfer changes two: it takes money from one account and puts it in another. Between those two stores the bank holds the wrong total. Locking each store on its own is not enough, because another thread could look in the gap. Hold the lock across both changes, and make every reader take the same lock, so nobody ever sees the halfway state.

Deciding is part of the operation too. Suppose a transfer first checks the balance and only then locks to move the money. Two threads can both pass the check:

```flow
[A: 100 >= 60, ok] --> [B: 100 >= 60, ok] --> [A takes 60: 40] --> [B takes 60: -20]
```

This is the classic **check-then-act** race. The check and the update must sit under the **same** lock, in one critical section, so the answer to the check is still true when you act on it.

Finally, every path out of a critical section must unlock. If one early `return` leaves the mutex locked, the next thread that calls `pthread_mutex_lock` waits forever. An easy shape is to work out the result inside the critical section, unlock once, then return the result. Checks that need no shared data, like argument checks, can come before the lock, so their error path has nothing to unlock.

## Your turn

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

`bank_init` checks its arguments, initializes the mutex with `pthread_mutex_init(&bank->lock, NULL)`, sets `naccounts`, and puts `initial_balance` in each account. Return `0`, or `-1` with `errno` set:

- `EINVAL` if `naccounts` is `0` or more than `BANK_MAX_ACCOUNTS`, or if `initial_balance` is negative. (`BANK_MAX_ACCOUNTS` accounts and a balance of `0` are both fine.)
- Otherwise the error number `pthread_mutex_init` returned.

`bank_transfer` moves `amount` from account `from` to account `to`:

- Return `-1` with `errno` set to `EINVAL` if `from` or `to` is not a valid account number (`0` to `naccounts - 1`), if `from == to`, or if `amount` is not positive.
- Lock the mutex. If `balance[from]` is less than `amount`, change nothing and return `1`. Otherwise subtract `amount` from `balance[from]`, add it to `balance[to]`, and return `0`. Moving everything an account holds is allowed.
- Unlock before returning, on both paths.

`bank_total` locks the mutex, adds up all balances, unlocks, and returns the sum.

The tests check each function alone, then hold the lock themselves to check that `bank_transfer` and `bank_total` wait for it and that only one of two competing transfers of 60 out of 100 succeeds, run thousands of transfers from several threads and check the exact balances, and run an auditor thread that calls `bank_total` during the transfers: it must always see the same total.

## Things to know

- `bank_init` needs no lock: no other thread can see the bank yet. Reading `naccounts` for the argument checks needs none either, because it never changes after `bank_init`.
- The tests check that the mutex is free after every call, on the success, the "not enough money" and the `EINVAL` paths. A test that hangs usually means some path returned with the mutex still locked.
- A normal mutex is not recursive: a thread that locks it twice waits for itself forever. Do not call `bank_total` from inside `bank_transfer` while you hold the lock.
- With a mutex you initialized and use correctly, `pthread_mutex_lock` and `pthread_mutex_unlock` do not fail, so you need not check their results here.
- The guest machine has a single CPU, so races show up rarely there. A missing lock is still a bug: the tests hold the lock themselves to check that your code waits for it.

## Summary

- Threads share memory. `x += n` is a load, an add and a store, so two threads doing it at once can lose an update.
- A `pthread_mutex_t` lets one thread at a time into a critical section: `pthread_mutex_lock` waits until the mutex is free, `pthread_mutex_unlock` lets the next thread in.
- `pthread_mutex_*` functions return `0` or an error number; they do not report errors in `errno`.
- Hold one lock for the whole operation: every change that must look atomic, every read of the shared data, and the check together with the act.
- Unlock on every path out, or the next thread waits forever.

Next, [Echo Over a Socket Pair](#/ex/socketpair-echo) leaves threads behind and connects two processes with a socket, a pipe that works both ways.

## Useful man pages

`man 3 pthread_mutex_init`, `man 3 pthread_mutex_lock`, `man 3 pthread_mutex_unlock`, `man 7 pthreads`
