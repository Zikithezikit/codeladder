#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "read_with_timeout.h"

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = ms / 1000;
    pause.tv_nsec = (ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL);
}

static double elapsed_ms(double start) {
    return (ladder_now() - start) * 1000.0;
}

/* SIGUSR1 interrupts the parent while it waits. The handler only counts. */
static volatile sig_atomic_t interruptions;

static void on_usr1(int sig) {
    (void)sig;
    interruptions++;
}

static int catch_usr1(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_usr1;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0;
    return sigaction(SIGUSR1, &sa, NULL);
}

/* In a child: wait until the parent sleeps in a system call (state S in
 * /proc/<pid>/stat), at most 5 seconds. */
static void wait_until_sleeping(pid_t pid) {
    char path[64];
    double deadline = ladder_now() + 5.0;
    snprintf(path, sizeof path, "/proc/%d/stat", (int)pid);
    while (ladder_now() < deadline) {
        char *stat = ladder_read_file(path, NULL);
        char *end = stat != NULL ? strrchr(stat, ')') : NULL;
        int sleeping = end != NULL && end[1] == ' ' && end[2] == 'S';
        free(stat);
        if (sleeping) {
            return;
        }
        sleep_ms(1);
    }
}

/* waitpid, retried when SIGUSR1 interrupts it. */
static pid_t reap(pid_t pid) {
    int status;
    pid_t r;
    do {
        r = waitpid(pid, &status, 0);
    } while (r == -1 && errno == EINTR);
    return r;
}

/* Fork a child that waits delay_ms, then writes msg into fd and exits. */
static pid_t write_later(int fds[2], long delay_ms, const char *msg) {
    pid_t pid = fork();
    if (pid == 0) {
        size_t len = strlen(msg);
        close(fds[0]);
        sleep_ms(delay_ms);
        _exit(write(fds[1], msg, len) == (ssize_t)len ? 0 : 1);
    }
    close(fds[1]);
    return pid;
}

static void test_returns_data_that_is_already_waiting(void) {
    int fds[2];
    char buf[16];
    ssize_t n;
    double start, waited;
    ASSERT_SYSCALL(pipe(fds));
    ASSERT_EQ_INT(5, write(fds[1], "hello", 5));
    start = ladder_now();
    n = read_with_timeout(fds[0], buf, sizeof buf, 3000);
    waited = elapsed_ms(start);
    close(fds[0]);
    close(fds[1]);
    ASSERT_EQ_INT(5, n);
    ASSERT_EQ_MEM("hello", 5, buf, 5);
    /* One read() returns what is there: 5 bytes, fewer than count. Waiting
     * for more until the 3 s timeout is not what read() does. */
    ASSERT_TRUE(waited < 1500);
}

static void test_reads_at_most_count_bytes(void) {
    int fds[2];
    char buf[16];
    ssize_t first, second;
    int flags;
    ASSERT_SYSCALL(pipe(fds));
    ASSERT_EQ_INT(11, write(fds[1], "hello world", 11));
    first = read_with_timeout(fds[0], buf, 5, 1000);
    second = first == 5 ? read_with_timeout(fds[0], buf + 5, sizeof buf - 5, 1000) : -1;
    flags = fcntl(fds[0], F_GETFL);
    close(fds[0]);
    close(fds[1]);
    ASSERT_EQ_INT(5, first);
    ASSERT_EQ_INT(6, second);
    ASSERT_EQ_MEM("hello world", 11, buf, 11);
    /* The descriptor belongs to the caller: it is still a blocking one. */
    ASSERT_TRUE(flags != -1 && !(flags & O_NONBLOCK));
}

static void test_returns_0_at_end_of_file(void) {
    int fds[2];
    char buf[16];
    ssize_t n;
    ASSERT_SYSCALL(pipe(fds));
    close(fds[1]);
    n = read_with_timeout(fds[0], buf, sizeof buf, 3000);
    close(fds[0]);
    ASSERT_EQ_INT(0, n);
}

static void test_returns_data_left_by_a_writer_that_closed(void) {
    int fds[2];
    char buf[16];
    ssize_t first, second;
    ASSERT_SYSCALL(pipe(fds));
    ASSERT_EQ_INT(3, write(fds[1], "bye", 3));
    /* poll reports POLLIN and POLLHUP together: data first, then EOF. */
    close(fds[1]);
    first = read_with_timeout(fds[0], buf, sizeof buf, 3000);
    second = read_with_timeout(fds[0], buf + 3, sizeof buf - 3, 3000);
    close(fds[0]);
    ASSERT_EQ_INT(3, first);
    ASSERT_EQ_MEM("bye", 3, buf, 3);
    ASSERT_EQ_INT(0, second);
}

static void test_fails_with_etimedout_when_no_data_arrives(void) {
    int fds[2];
    char buf[16];
    ssize_t n;
    int err;
    double start, waited;
    ASSERT_SYSCALL(pipe(fds));
    start = ladder_now();
    errno = 0;
    n = read_with_timeout(fds[0], buf, sizeof buf, 100);
    err = errno;
    waited = elapsed_ms(start);
    close(fds[0]);
    close(fds[1]);
    ASSERT_EQ_INT(-1, n);
    ASSERT_EQ_STR("ETIMEDOUT", ladder_errno_name(err));
    /* It waited for the whole 100 ms. */
    ASSERT_TRUE(waited >= 90);
}

static void test_timeout_0_checks_without_waiting(void) {
    int fds[2], err;
    char buf[16] = {0};
    ssize_t empty, full;
    ASSERT_SYSCALL(pipe(fds));
    errno = 0;
    empty = read_with_timeout(fds[0], buf, sizeof buf, 0);
    err = errno;
    full = write(fds[1], "x", 1) == 1 ? read_with_timeout(fds[0], buf, sizeof buf, 0) : -1;
    close(fds[0]);
    close(fds[1]);
    /* An empty pipe: not readable right now. */
    ASSERT_EQ_INT(-1, empty);
    ASSERT_EQ_STR("ETIMEDOUT", ladder_errno_name(err));
    /* A pipe with data in it. */
    ASSERT_EQ_INT(1, full);
    ASSERT_EQ_INT('x', buf[0]);
}

static void test_waits_for_data_that_arrives_later(void) {
    int fds[2];
    char buf[16];
    ssize_t n;
    pid_t pid;
    ASSERT_SYSCALL(pipe(fds));
    pid = write_later(fds, 50, "late");
    n = pid > 0 ? read_with_timeout(fds[0], buf, sizeof buf, 5000) : -1;
    close(fds[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_EQ_INT(4, n);
    ASSERT_EQ_MEM("late", 4, buf, 4);
}

static void test_negative_timeout_waits_without_limit(void) {
    int fds[2];
    char buf[16];
    ssize_t n;
    pid_t pid;
    ASSERT_SYSCALL(pipe(fds));
    pid = write_later(fds, 150, "patience");
    n = pid > 0 ? read_with_timeout(fds[0], buf, sizeof buf, -1) : -1;
    close(fds[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_EQ_INT(8, n);
    ASSERT_EQ_MEM("patience", 8, buf, 8);
}

static void test_keeps_waiting_when_a_signal_interrupts_poll(void) {
    int fds[2], err;
    char buf[16];
    ssize_t n;
    pid_t pid;
    ASSERT_SYSCALL(catch_usr1());
    ASSERT_SYSCALL(pipe(fds));
    pid = fork();
    if (pid == 0) {
        /* Interrupt the waiting parent three times, then send the data. */
        int i;
        close(fds[0]);
        for (i = 0; i < 3; ++i) {
            wait_until_sleeping(getppid());
            kill(getppid(), SIGUSR1);
            sleep_ms(20);
        }
        _exit(write(fds[1], "done", 4) == 4 ? 0 : 1);
    }
    close(fds[1]);
    errno = 0;
    n = pid > 0 ? read_with_timeout(fds[0], buf, sizeof buf, 5000) : -1;
    err = errno;
    close(fds[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_TRUE(interruptions > 0);
    /* EINTR here means the function gave up when a signal arrived. */
    ASSERT_FALSE(n == -1 && err == EINTR);
    ASSERT_EQ_INT(4, n);
    ASSERT_EQ_MEM("done", 4, buf, 4);
}

static void test_negative_timeout_keeps_waiting_after_a_signal(void) {
    int fds[2], err;
    char buf[16];
    ssize_t n;
    pid_t pid;
    ASSERT_SYSCALL(catch_usr1());
    ASSERT_SYSCALL(pipe(fds));
    pid = fork();
    if (pid == 0) {
        /* Interrupt the waiting parent once, then send the data later. */
        close(fds[0]);
        wait_until_sleeping(getppid());
        kill(getppid(), SIGUSR1);
        sleep_ms(100);
        _exit(write(fds[1], "still", 5) == 5 ? 0 : 1);
    }
    close(fds[1]);
    errno = 0;
    n = pid > 0 ? read_with_timeout(fds[0], buf, sizeof buf, -1) : -1;
    err = errno;
    close(fds[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_TRUE(interruptions > 0);
    /* No limit means no limit, also after a signal: never ETIMEDOUT. */
    ASSERT_FALSE(n == -1 && err == ETIMEDOUT);
    ASSERT_EQ_INT(5, n);
    ASSERT_EQ_MEM("still", 5, buf, 5);
}

static void test_signals_do_not_extend_the_timeout(void) {
    int fds[2], err;
    char buf[16];
    ssize_t n;
    double start, waited;
    pid_t pid;
    ASSERT_SYSCALL(catch_usr1());
    ASSERT_SYSCALL(pipe(fds));
    pid = fork();
    if (pid == 0) {
        /* A signal every 25 ms for 1.2 seconds, and never any data. */
        int i;
        close(fds[0]);
        for (i = 0; i < 48; ++i) {
            kill(getppid(), SIGUSR1);
            sleep_ms(25);
        }
        _exit(0);
    }
    /* Start once the signals are coming (at most 5 s, on a slow machine). */
    start = ladder_now();
    while (pid > 0 && interruptions == 0 && ladder_now() - start < 5.0) {
        sleep_ms(1);
    }
    start = ladder_now();
    errno = 0;
    n = pid > 0 ? read_with_timeout(fds[0], buf, sizeof buf, 200) : -1;
    err = errno;
    waited = elapsed_ms(start);
    if (pid > 0) {
        kill(pid, SIGKILL);
    }
    close(fds[0]);
    close(fds[1]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_TRUE(interruptions > 0);
    ASSERT_EQ_INT(-1, n);
    ASSERT_EQ_STR("ETIMEDOUT", ladder_errno_name(err));
    ASSERT_TRUE(waited >= 180);
    /* Starting the whole 200 ms over after each signal would end ~1.4 s. */
    ASSERT_TRUE(waited < 900);
}

static void test_fails_with_ebadf_for_a_closed_descriptor(void) {
    int fds[2];
    char buf[16];
    ASSERT_SYSCALL(pipe(fds));
    close(fds[0]);
    close(fds[1]);
    ASSERT_ERRNO(read_with_timeout(fds[0], buf, sizeof buf, 1000), EBADF);
}

int main(void) {
    RUN_TEST(test_returns_data_that_is_already_waiting, "returns data that is already waiting, at once");
    RUN_TEST(test_reads_at_most_count_bytes, "reads at most count bytes and leaves the rest");
    RUN_TEST(test_returns_0_at_end_of_file, "returns 0 at end of file");
    RUN_TEST(test_returns_data_left_by_a_writer_that_closed,
             "returns the data a writer left before closing, then 0");
    RUN_TEST(test_fails_with_etimedout_when_no_data_arrives,
             "fails with ETIMEDOUT after the timeout when no data arrives");
    RUN_TEST(test_timeout_0_checks_without_waiting, "a timeout of 0 checks without waiting");
    RUN_TEST(test_waits_for_data_that_arrives_later,
             "waits for data that arrives later");
    RUN_TEST(test_negative_timeout_waits_without_limit,
             "a negative timeout waits without a limit");
    RUN_TEST(test_keeps_waiting_when_a_signal_interrupts_poll,
             "keeps waiting when a signal interrupts poll() (EINTR)");
    RUN_TEST(test_negative_timeout_keeps_waiting_after_a_signal,
             "a negative timeout keeps waiting after a signal interrupts poll()");
    RUN_TEST(test_signals_do_not_extend_the_timeout,
             "signals do not make the wait longer than the timeout");
    RUN_TEST(test_fails_with_ebadf_for_a_closed_descriptor,
             "fails with EBADF for a descriptor that is not open");
    return ladder_done();
}
