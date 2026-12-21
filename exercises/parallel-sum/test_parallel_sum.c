#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>

#include "parallel_sum.h"

/* Number of threads in this process right now. */
static int count_threads(void) {
    DIR *d = opendir("/proc/self/task");
    struct dirent *ent;
    int n = 0;
    if (d == NULL) {
        return -1;
    }
    while ((ent = readdir(d)) != NULL) {
        if (ent->d_name[0] != '.') {
            ++n;
        }
    }
    closedir(d);
    return n;
}

/* Number of threads once the ones that are ending are gone: pthread_join
 * can return a moment before the kernel removes the thread from
 * /proc/self/task. A thread that is still running never disappears, so
 * this waits at most 2 seconds. */
static int count_threads_settled(void) {
    double deadline = ladder_now() + 2.0;
    int n = count_threads();
    while (n > 1 && ladder_now() < deadline) {
        struct timespec pause = {0, 1000 * 1000};
        nanosleep(&pause, NULL);
        n = count_threads();
    }
    return n;
}

static void test_sums_with_one_thread(void) {
    long values[] = {1, 2, 3, 4, 5};
    long sum = -1;
    ASSERT_SYSCALL(parallel_sum(values, 5, 1, &sum));
    ASSERT_EQ_INT(15, sum);
}

static void test_sums_with_four_threads(void) {
    long values[] = {10, 20, 30, 40, 50, 60, 70, 80};
    long sum = -1;
    ASSERT_SYSCALL(parallel_sum(values, 8, 4, &sum));
    ASSERT_EQ_INT(360, sum);
}

static void test_sums_when_the_parts_cannot_be_equal(void) {
    long values[] = {1, 2, 4, 8, 16, 32, 64, 128, 256, 512};
    long sum = -1;
    /* 10 numbers, 3 threads: parts of 4, 3 and 3 numbers. Every number
     * must be counted exactly once. */
    ASSERT_SYSCALL(parallel_sum(values, 10, 3, &sum));
    ASSERT_EQ_INT(1023, sum);
    ASSERT_SYSCALL(parallel_sum(values, 10, 7, &sum));
    ASSERT_EQ_INT(1023, sum);
}

static void test_sums_with_more_threads_than_numbers(void) {
    long values[] = {100, -1, 1000};
    long sum = -1;
    ASSERT_SYSCALL(parallel_sum(values, 3, 8, &sum));
    ASSERT_EQ_INT(1099, sum);
}

static void test_the_sum_of_no_numbers_is_zero(void) {
    long sum = -1;
    ASSERT_SYSCALL(parallel_sum(NULL, 0, 4, &sum));
    ASSERT_EQ_INT(0, sum);
}

static void test_sums_200000_numbers_with_7_threads(void) {
    size_t count = 200000, i;
    long *values = malloc(count * sizeof *values);
    long expected = 0, sum = -1;
    for (i = 0; i < count; ++i) {
        values[i] = (long)(i % 1000) - (i % 3 == 0 ? 700 : 0);
        expected += values[i];
    }
    ASSERT_SYSCALL(parallel_sum(values, count, 7, &sum));
    ASSERT_EQ_INT(expected, sum);
    /* The numbers were only read. */
    ASSERT_EQ_INT(-700, values[0]);
    ASSERT_EQ_INT(999, values[199999]);
    free(values);
}

static void test_joins_every_thread_it_starts(void) {
    long values[64];
    long sum = -1;
    int i;
    for (i = 0; i < 64; ++i) {
        values[i] = i;
    }
    ASSERT_EQ_INT(1, count_threads());
    ASSERT_SYSCALL(parallel_sum(values, 64, 16, &sum));
    ASSERT_EQ_INT(2016, sum);
    /* Only the main thread is left. */
    ASSERT_EQ_INT(1, count_threads_settled());
}

static void test_fails_with_einval_without_threads(void) {
    long values[] = {1, 2, 3};
    long sum = 77;
    ASSERT_ERRNO(parallel_sum(values, 3, 0, &sum), EINVAL);
    ASSERT_ERRNO(parallel_sum(values, 3, -2, &sum), EINVAL);
    ASSERT_EQ_INT(77, sum); /* unchanged */
}

static void *do_nothing(void *arg) {
    return arg;
}

static void test_reports_the_error_of_pthread_create(void) {
    long values[] = {1, 2, 3, 4};
    long sum = 77;
    struct rlimit old, none;
    pthread_t probe;
    int r, saved, probe_err;

    /* A process limit of 1 (this user already runs more) makes every new
     * thread fail with EAGAIN. */
    getrlimit(RLIMIT_NPROC, &old);
    none = old;
    none.rlim_cur = 1;
    setrlimit(RLIMIT_NPROC, &none);
    probe_err = pthread_create(&probe, NULL, do_nothing, NULL);
    if (probe_err == 0) {
        /* The limit does not apply here (running as root?): nothing to test. */
        setrlimit(RLIMIT_NPROC, &old);
        pthread_join(probe, NULL);
        return;
    }
    errno = 0;
    r = parallel_sum(values, 4, 2, &sum);
    saved = errno;
    setrlimit(RLIMIT_NPROC, &old);

    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EAGAIN, saved);
    ASSERT_EQ_INT(77, sum); /* unchanged */
}

int main(void) {
    RUN_TEST(test_sums_with_one_thread, "sums with one thread");
    RUN_TEST(test_sums_with_four_threads, "sums with four threads");
    RUN_TEST(test_sums_when_the_parts_cannot_be_equal,
             "sums when the parts cannot all be the same size");
    RUN_TEST(test_sums_with_more_threads_than_numbers, "sums with more threads than numbers");
    RUN_TEST(test_the_sum_of_no_numbers_is_zero, "the sum of no numbers is 0");
    RUN_TEST(test_sums_200000_numbers_with_7_threads, "sums 200000 numbers with 7 threads");
    RUN_TEST(test_joins_every_thread_it_starts, "joins every thread it starts");
    RUN_TEST(test_fails_with_einval_without_threads, "fails with EINVAL when nthreads < 1");
    RUN_TEST(test_reports_the_error_of_pthread_create,
             "fails with pthread_create's error (EAGAIN) when no thread can start");
    return ladder_done();
}
