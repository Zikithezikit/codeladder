#include "ladder.h"

#include <errno.h>
#include <pthread.h>
#include <string.h>
#include <time.h>

#include "mutex_counter.h"

static void sleep_ms(long ms) {
    struct timespec t = {ms / 1000, (ms % 1000) * 1000000L};
    while (nanosleep(&t, &t) == -1 && errno == EINTR) {
    }
}

/* 1 if the bank's mutex is free right now (and leaves it free). */
static int lock_is_free(struct bank *b) {
    if (pthread_mutex_trylock(&b->lock) != 0) {
        return 0;
    }
    pthread_mutex_unlock(&b->lock);
    return 1;
}

static void test_bank_init_opens_the_accounts(void) {
    struct bank b;
    size_t i;
    memset(&b, 0xab, sizeof b);
    ASSERT_SYSCALL(bank_init(&b, 5, 250));
    ASSERT_EQ_INT(5, b.naccounts);
    for (i = 0; i < 5; ++i) {
        ASSERT_EQ_INT(250, b.balance[i]);
    }
    ASSERT_TRUE(lock_is_free(&b));
    ASSERT_EQ_INT(1250, bank_total(&b));
}

static void test_bank_init_rejects_bad_arguments(void) {
    struct bank b;
    ASSERT_ERRNO(bank_init(&b, 0, 100), EINVAL);
    ASSERT_ERRNO(bank_init(&b, BANK_MAX_ACCOUNTS + 1, 100), EINVAL);
    ASSERT_ERRNO(bank_init(&b, 3, -1), EINVAL);
    ASSERT_SYSCALL(bank_init(&b, BANK_MAX_ACCOUNTS, 0));
}

static void test_bank_transfer_moves_money(void) {
    struct bank b;
    ASSERT_SYSCALL(bank_init(&b, 3, 100));
    ASSERT_EQ_INT(0, bank_transfer(&b, 0, 2, 30));
    ASSERT_EQ_INT(0, bank_transfer(&b, 2, 1, 130)); /* everything account 2 has */
    ASSERT_EQ_INT(70, b.balance[0]);
    ASSERT_EQ_INT(230, b.balance[1]);
    ASSERT_EQ_INT(0, b.balance[2]);
    ASSERT_EQ_INT(300, bank_total(&b));
}

static void test_bank_transfer_refuses_without_enough_money(void) {
    struct bank b;
    ASSERT_SYSCALL(bank_init(&b, 2, 50));
    ASSERT_EQ_INT(1, bank_transfer(&b, 0, 1, 51));
    ASSERT_EQ_INT(50, b.balance[0]);
    ASSERT_EQ_INT(50, b.balance[1]);
}

static void test_bank_transfer_rejects_bad_arguments(void) {
    struct bank b;
    ASSERT_SYSCALL(bank_init(&b, 3, 100));
    /* If this test hangs, an error path returned with the mutex still
     * locked, and the next call waits for it forever. */
    ASSERT_ERRNO(bank_transfer(&b, 3, 0, 10), EINVAL); /* accounts are 0, 1, 2 */
    ASSERT_ERRNO(bank_transfer(&b, 0, 3, 10), EINVAL);
    ASSERT_ERRNO(bank_transfer(&b, 0, 7, 10), EINVAL);
    ASSERT_ERRNO(bank_transfer(&b, 1, 1, 10), EINVAL);
    ASSERT_ERRNO(bank_transfer(&b, 0, 1, 0), EINVAL);
    ASSERT_ERRNO(bank_transfer(&b, 0, 1, -10), EINVAL);
    ASSERT_EQ_INT(300, bank_total(&b));
}

static void test_the_mutex_is_released_on_every_path(void) {
    struct bank b;
    ASSERT_SYSCALL(bank_init(&b, 2, 10));
    ASSERT_EQ_INT(0, bank_transfer(&b, 0, 1, 5));
    ASSERT_TRUE(lock_is_free(&b));
    ASSERT_EQ_INT(1, bank_transfer(&b, 0, 1, 500));
    ASSERT_TRUE(lock_is_free(&b));
    ASSERT_ERRNO(bank_transfer(&b, 0, 0, 1), EINVAL);
    ASSERT_TRUE(lock_is_free(&b));
    ASSERT_EQ_INT(20, bank_total(&b));
    ASSERT_TRUE(lock_is_free(&b));
}

/* ------------------------------------------------- with several threads */

struct job {
    struct bank *bank;
    size_t from, to;
    long amount;
    int times;
    int result; /* the last result of bank_transfer, or the failures */
    long total; /* for total_thread */
};

static void *transfer_thread(void *arg) {
    struct job *j = arg;
    int i;
    for (i = 0; i < j->times; ++i) {
        j->result = bank_transfer(j->bank, j->from, j->to, j->amount);
    }
    return NULL;
}

static void *total_thread(void *arg) {
    struct job *j = arg;
    j->total = bank_total(j->bank);
    return NULL;
}

static void test_bank_transfer_waits_while_the_lock_is_held(void) {
    struct bank b;
    struct job j;
    pthread_t t;
    long seen_from, seen_to;
    ASSERT_SYSCALL(bank_init(&b, 2, 100));
    j.bank = &b;
    j.from = 0;
    j.to = 1;
    j.amount = 40;
    j.times = 1;
    j.result = -2;
    pthread_mutex_lock(&b.lock); /* the test holds the lock... */
    ASSERT_EQ_INT(0, pthread_create(&t, NULL, transfer_thread, &j));
    sleep_ms(80);
    seen_from = b.balance[0]; /* ...so the transfer cannot have happened */
    seen_to = b.balance[1];
    pthread_mutex_unlock(&b.lock);
    pthread_join(t, NULL);
    ASSERT_EQ_INT(100, seen_from);
    ASSERT_EQ_INT(100, seen_to);
    ASSERT_EQ_INT(0, j.result);
    ASSERT_EQ_INT(60, b.balance[0]);
    ASSERT_EQ_INT(140, b.balance[1]);
}

static void test_bank_total_waits_while_the_lock_is_held(void) {
    struct bank b;
    struct job j;
    pthread_t t;
    long seen;
    ASSERT_SYSCALL(bank_init(&b, 2, 100));
    j.bank = &b;
    j.total = -1;
    pthread_mutex_lock(&b.lock);
    /* The test makes a transfer by hand, holding the lock. Halfway through,
     * account 0 is already charged and account 1 not yet paid: nobody may
     * see the bank in this state. */
    b.balance[0] -= 30;
    ASSERT_EQ_INT(0, pthread_create(&t, NULL, total_thread, &j));
    sleep_ms(80);
    seen = j.total; /* bank_total must still be waiting for the lock */
    b.balance[1] += 30;
    pthread_mutex_unlock(&b.lock);
    pthread_join(t, NULL);
    ASSERT_EQ_INT(-1, seen);
    ASSERT_EQ_INT(200, j.total);
}

static void test_checks_and_moves_under_the_same_lock(void) {
    struct bank b;
    struct job j[2];
    pthread_t t[2];
    int i, moved, refused;
    ASSERT_SYSCALL(bank_init(&b, 2, 100));
    pthread_mutex_lock(&b.lock);
    /* Two threads try to take 60 out of 100 while the test holds the lock.
     * Only one of them may succeed, however their steps interleave. */
    for (i = 0; i < 2; ++i) {
        j[i].bank = &b;
        j[i].from = 0;
        j[i].to = 1;
        j[i].amount = 60;
        j[i].times = 1;
        j[i].result = -2;
        pthread_create(&t[i], NULL, transfer_thread, &j[i]);
    }
    sleep_ms(80);
    pthread_mutex_unlock(&b.lock);
    pthread_join(t[0], NULL);
    pthread_join(t[1], NULL);
    moved = (j[0].result == 0) + (j[1].result == 0);
    refused = (j[0].result == 1) + (j[1].result == 1);
    /* moved == 2: both threads saw 100 before either took its 60. */
    ASSERT_EQ_INT(1, moved);
    ASSERT_EQ_INT(1, refused);
    ASSERT_EQ_INT(40, b.balance[0]);
    ASSERT_EQ_INT(160, b.balance[1]);
}

static void test_concurrent_transfers_give_exact_balances(void) {
    struct bank b;
    struct job jobs[4];
    pthread_t threads[4];
    int i;
    ASSERT_SYSCALL(bank_init(&b, 5, 0));
    b.balance[0] = 100000; /* before any thread starts */
    for (i = 0; i < 4; ++i) {
        jobs[i].bank = &b;
        jobs[i].from = 0;
        jobs[i].to = (size_t)i + 1;
        jobs[i].amount = 1;
        jobs[i].times = 3000;
        jobs[i].result = -2;
        ASSERT_EQ_INT(0, pthread_create(&threads[i], NULL, transfer_thread, &jobs[i]));
    }
    for (i = 0; i < 4; ++i) {
        pthread_join(threads[i], NULL);
    }
    ASSERT_EQ_INT(100000 - 4 * 3000, b.balance[0]);
    for (i = 1; i <= 4; ++i) {
        ASSERT_EQ_INT(3000, b.balance[i]);
    }
}

struct shuffle {
    struct bank *bank;
    unsigned seed;
    int errors; /* results other than 0 or 1 */
};

static void *shuffle_thread(void *arg) {
    struct shuffle *s = arg;
    int i;
    for (i = 0; i < 3000; ++i) {
        size_t from, to;
        int r;
        s->seed = s->seed * 1103515245u + 12345u;
        from = (s->seed >> 16) % 4;
        to = (from + 1 + (s->seed >> 8) % 3) % 4;
        r = bank_transfer(s->bank, from, to, 1 + (long)((s->seed >> 4) % 40));
        if (r != 0 && r != 1) {
            ++s->errors;
        }
    }
    return NULL;
}

struct audit {
    struct bank *bank;
    volatile int stop;
    long checks, bad;
};

static void *audit_thread(void *arg) {
    struct audit *a = arg;
    while (!a->stop) {
        if (bank_total(a->bank) != 400) {
            ++a->bad;
        }
        ++a->checks;
    }
    return NULL;
}

static void test_money_is_never_created_or_destroyed(void) {
    struct bank b;
    struct shuffle s[3];
    struct audit a;
    pthread_t workers[3], auditor;
    int i;
    ASSERT_SYSCALL(bank_init(&b, 4, 100));
    a.bank = &b;
    a.stop = 0;
    a.checks = a.bad = 0;
    ASSERT_EQ_INT(0, pthread_create(&auditor, NULL, audit_thread, &a));
    for (i = 0; i < 3; ++i) {
        s[i].bank = &b;
        s[i].seed = 17u + 31u * (unsigned)i;
        s[i].errors = 0;
        pthread_create(&workers[i], NULL, shuffle_thread, &s[i]);
    }
    for (i = 0; i < 3; ++i) {
        pthread_join(workers[i], NULL);
    }
    a.stop = 1;
    pthread_join(auditor, NULL);
    for (i = 0; i < 3; ++i) {
        ASSERT_EQ_INT(0, s[i].errors);
    }
    /* Every snapshot bank_total took added up to the 400 the bank holds. */
    ASSERT_EQ_INT(0, a.bad);
    ASSERT_EQ_INT(400, bank_total(&b));
    for (i = 0; i < 4; ++i) {
        ASSERT_TRUE(b.balance[i] >= 0);
    }
}

int main(void) {
    RUN_TEST(test_bank_init_opens_the_accounts, "bank_init opens the accounts");
    RUN_TEST(test_bank_init_rejects_bad_arguments, "bank_init rejects bad arguments with EINVAL");
    RUN_TEST(test_bank_transfer_moves_money, "bank_transfer moves money between accounts");
    RUN_TEST(test_bank_transfer_refuses_without_enough_money,
             "bank_transfer refuses (returns 1) when the money is not there");
    RUN_TEST(test_bank_transfer_rejects_bad_arguments,
             "bank_transfer rejects bad arguments with EINVAL");
    RUN_TEST(test_the_mutex_is_released_on_every_path, "the mutex is released on every path");
    RUN_TEST(test_bank_transfer_waits_while_the_lock_is_held,
             "bank_transfer waits while another thread holds the lock");
    RUN_TEST(test_bank_total_waits_while_the_lock_is_held,
             "bank_total waits while another thread holds the lock");
    RUN_TEST(test_checks_and_moves_under_the_same_lock,
             "checks the balance and moves the money under the same lock");
    RUN_TEST(test_concurrent_transfers_give_exact_balances,
             "4 threads making 3000 transfers each give exact balances");
    RUN_TEST(test_money_is_never_created_or_destroyed,
             "concurrent transfers never create or destroy money");
    return ladder_done();
}
