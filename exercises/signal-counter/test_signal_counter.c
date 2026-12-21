#include "ladder.h"

#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "signal_counter.h"

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = ms / 1000;
    pause.tv_nsec = (ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL);
}

static int is_counting_handler(int sig) {
    struct sigaction now;
    if (sigaction(sig, NULL, &now) == -1) {
        return 0;
    }
    return now.sa_handler != SIG_DFL && now.sa_handler != SIG_IGN;
}

static void test_starts_with_both_counts_at_zero(void) {
    ASSERT_SYSCALL(start_counting());
    ASSERT_EQ_INT(0, signal_count(SIGUSR1));
    ASSERT_EQ_INT(0, signal_count(SIGUSR2));
}

static void test_installs_handlers_with_sa_restart(void) {
    struct sigaction now;
    ASSERT_SYSCALL(start_counting());
    ASSERT_TRUE(is_counting_handler(SIGUSR1));
    ASSERT_TRUE(is_counting_handler(SIGUSR2));
    ASSERT_SYSCALL(sigaction(SIGUSR1, NULL, &now));
    ASSERT_TRUE(now.sa_flags & SA_RESTART);
    ASSERT_SYSCALL(sigaction(SIGUSR2, NULL, &now));
    ASSERT_TRUE(now.sa_flags & SA_RESTART);
}

static void test_counts_one_signal(void) {
    ASSERT_SYSCALL(start_counting());
    /* A signal a process sends itself is delivered before raise() returns. */
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_EQ_INT(1, signal_count(SIGUSR1));
    ASSERT_EQ_INT(0, signal_count(SIGUSR2));
}

static void test_counts_each_signal_separately(void) {
    ASSERT_SYSCALL(start_counting());
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_EQ_INT(2, signal_count(SIGUSR1));
    ASSERT_EQ_INT(3, signal_count(SIGUSR2));
}

static void test_keeps_counting_after_the_first_signal(void) {
    int i;
    ASSERT_SYSCALL(start_counting());
    for (i = 0; i < 100; ++i) {
        ASSERT_SYSCALL(raise(SIGUSR1));
    }
    ASSERT_EQ_INT(100, signal_count(SIGUSR1));
    ASSERT_TRUE(is_counting_handler(SIGUSR1));
}

/* A child sends SIGUSR2 five times. Standard signals do not queue, so it
 * waits for an acknowledgment through a pipe after each one; the parent
 * sends it once the handler has run. */
static void test_counts_signals_sent_by_another_process(void) {
    int ack[2], i, status;
    sigset_t usr2, old;
    pid_t pid;

    ASSERT_SYSCALL(start_counting());
    ASSERT_SYSCALL(pipe(ack));
    sigemptyset(&usr2);
    sigaddset(&usr2, SIGUSR2);
    /* Blocked until sigsuspend, so no signal slips in before we wait for it. */
    ASSERT_SYSCALL(sigprocmask(SIG_BLOCK, &usr2, &old));
    pid = fork();
    if (pid == 0) {
        char c;
        close(ack[1]);
        for (i = 0; i < 5; ++i) {
            if (kill(getppid(), SIGUSR2) == -1 || read(ack[0], &c, 1) != 1) {
                _exit(1);
            }
        }
        _exit(0);
    }
    for (i = 0; i < 5 && pid > 0; ++i) {
        /* Unblocks SIGUSR2 and sleeps until a handler has run. */
        sigsuspend(&old);
        if (write(ack[1], "k", 1) != 1) {
            break;
        }
    }
    sigprocmask(SIG_SETMASK, &old, NULL);
    close(ack[0]);
    close(ack[1]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, waitpid(pid, &status, 0));
    ASSERT_EQ_INT(5, signal_count(SIGUSR2));
    ASSERT_EQ_INT(0, signal_count(SIGUSR1));
}

static void test_counts_a_signal_sent_while_blocked_once(void) {
    sigset_t usr1, old;
    ASSERT_SYSCALL(start_counting());
    sigemptyset(&usr1);
    sigaddset(&usr1, SIGUSR1);
    ASSERT_SYSCALL(sigprocmask(SIG_BLOCK, &usr1, &old));
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR1));
    /* Blocked: the signal is pending, the handler has not run yet. */
    ASSERT_EQ_INT(0, signal_count(SIGUSR1));
    /* Unblocking delivers it, once: a pending signal is one bit, not a queue. */
    ASSERT_SYSCALL(sigprocmask(SIG_SETMASK, &old, NULL));
    ASSERT_EQ_INT(1, signal_count(SIGUSR1));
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

static void test_restarts_a_read_interrupted_by_a_counted_signal(void) {
    int fds[2], status, read_errno;
    char c = 0;
    ssize_t n;
    pid_t pid;

    ASSERT_SYSCALL(start_counting());
    ASSERT_SYSCALL(pipe(fds));
    pid = fork();
    if (pid == 0) {
        /* Interrupt the parent's read() with SIGUSR1, then send it a byte. */
        close(fds[0]);
        wait_until_sleeping(getppid());
        kill(getppid(), SIGUSR1);
        sleep_ms(50);
        _exit(write(fds[1], "x", 1) == 1 ? 0 : 1);
    }
    close(fds[1]);
    n = pid > 0 ? read(fds[0], &c, 1) : -1;
    read_errno = errno;
    close(fds[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, waitpid(pid, &status, 0));
    /* EINTR here means the handler was installed without SA_RESTART. */
    ASSERT_FALSE(n == -1 && read_errno == EINTR);
    ASSERT_EQ_INT(1, n);
    ASSERT_EQ_INT('x', c);
    ASSERT_EQ_INT(1, signal_count(SIGUSR1));
}

static void test_start_counting_resets_the_counts(void) {
    ASSERT_SYSCALL(start_counting());
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_SYSCALL(stop_counting());
    ASSERT_SYSCALL(start_counting());
    ASSERT_EQ_INT(0, signal_count(SIGUSR1));
    ASSERT_EQ_INT(0, signal_count(SIGUSR2));
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_EQ_INT(1, signal_count(SIGUSR2));
}

static void test_stop_counting_restores_the_old_dispositions(void) {
    struct sigaction ignore, now;
    memset(&ignore, 0, sizeof ignore);
    ignore.sa_handler = SIG_IGN;
    sigemptyset(&ignore.sa_mask);
    /* Before: SIGUSR1 has its default action, SIGUSR2 is ignored. */
    ASSERT_SYSCALL(sigaction(SIGUSR2, &ignore, NULL));

    ASSERT_SYSCALL(start_counting());
    ASSERT_SYSCALL(raise(SIGUSR1));
    ASSERT_SYSCALL(raise(SIGUSR2));
    ASSERT_SYSCALL(stop_counting());

    ASSERT_SYSCALL(sigaction(SIGUSR1, NULL, &now));
    ASSERT_TRUE(now.sa_handler == SIG_DFL);
    ASSERT_SYSCALL(sigaction(SIGUSR2, NULL, &now));
    ASSERT_TRUE(now.sa_handler == SIG_IGN);
    ASSERT_SYSCALL(raise(SIGUSR2)); /* ignored again: not counted */
    /* The counts keep the values they had when counting stopped. */
    ASSERT_EQ_INT(1, signal_count(SIGUSR1));
    ASSERT_EQ_INT(1, signal_count(SIGUSR2));
}

static void test_signal_count_rejects_other_signals(void) {
    ASSERT_SYSCALL(start_counting());
    ASSERT_ERRNO(signal_count(SIGTERM), EINVAL);
    ASSERT_ERRNO(signal_count(0), EINVAL);
}

int main(void) {
    RUN_TEST(test_starts_with_both_counts_at_zero, "starts with both counts at zero");
    RUN_TEST(test_installs_handlers_with_sa_restart,
             "installs a handler for SIGUSR1 and SIGUSR2 with SA_RESTART");
    RUN_TEST(test_counts_one_signal, "counts one SIGUSR1");
    RUN_TEST(test_counts_each_signal_separately, "counts SIGUSR1 and SIGUSR2 separately");
    RUN_TEST(test_keeps_counting_after_the_first_signal,
             "keeps counting after the first signal (100 signals)");
    RUN_TEST(test_counts_signals_sent_by_another_process,
             "counts signals sent by another process");
    RUN_TEST(test_counts_a_signal_sent_while_blocked_once,
             "counts a signal sent three times while blocked once (signals do not queue)");
    RUN_TEST(test_restarts_a_read_interrupted_by_a_counted_signal,
             "lets a read() interrupted by a counted signal continue (SA_RESTART)");
    RUN_TEST(test_start_counting_resets_the_counts, "start_counting resets the counts");
    RUN_TEST(test_stop_counting_restores_the_old_dispositions,
             "stop_counting restores the dispositions from before and keeps the counts");
    RUN_TEST(test_signal_count_rejects_other_signals,
             "signal_count fails with EINVAL for other signals");
    return ladder_done();
}
