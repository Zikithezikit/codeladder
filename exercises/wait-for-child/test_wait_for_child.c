#include "ladder.h"

#include <errno.h>
#include <signal.h>
#include <string.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "wait_for_child.h"

/* Start a child that exits at once with code. */
static pid_t start_child(int code) {
    pid_t pid = fork();
    if (pid == 0) {
        _exit(code);
    }
    return pid;
}

/*
 * Start a child that blocks until the test releases it, then exits with
 * code. *release is the write end of a pipe the child reads from: closing
 * it gives the child end-of-file. Returns the pid, or -1.
 */
static pid_t start_blocked_child(int code, int *release) {
    int fds[2];
    pid_t pid;
    char c;
    if (pipe(fds) == -1) {
        return -1;
    }
    pid = fork();
    if (pid == 0) {
        close(fds[1]);
        while (read(fds[0], &c, 1) == -1 && errno == EINTR) {
        }
        _exit(code);
    }
    close(fds[0]);
    if (pid == -1) {
        close(fds[1]);
        return -1;
    }
    *release = fds[1];
    return pid;
}

/* Kill and wait for a child the code under test failed to wait for. */
static void kill_and_reap(pid_t pid) {
    kill(pid, SIGKILL);
    while (waitpid(pid, NULL, 0) == -1 && errno == EINTR) {
    }
}

static void test_returns_zero_for_a_child_that_exited_with_zero(void) {
    pid_t pid = start_child(0);
    int r;
    ASSERT_TRUE(pid > 0);
    r = wait_for_child(pid);
    if (r == -1) {
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(0, r);
}

static void test_returns_the_exit_code(void) {
    static const int codes[] = {1, 42, 255};
    size_t i;
    for (i = 0; i < sizeof codes / sizeof codes[0]; ++i) {
        pid_t pid = start_child(codes[i]);
        int r;
        ASSERT_TRUE(pid > 0);
        r = wait_for_child(pid);
        if (r == -1) {
            kill_and_reap(pid);
        }
        ASSERT_EQ_INT(codes[i], r);
    }
}

static void test_returns_128_plus_the_signal_for_a_killed_child(void) {
    int release, r;
    pid_t pid = start_blocked_child(0, &release);
    ASSERT_TRUE(pid > 0);
    kill(pid, SIGKILL);
    r = wait_for_child(pid);
    close(release);
    if (r == -1) {
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(128 + SIGKILL, r);

    pid = start_blocked_child(0, &release);
    ASSERT_TRUE(pid > 0);
    kill(pid, SIGTERM);
    r = wait_for_child(pid);
    close(release);
    if (r == -1) {
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(128 + SIGTERM, r);
}

static void test_waits_for_the_given_child_only(void) {
    siginfo_t info;
    int release, second_code;
    pid_t first = start_child(1);
    pid_t second;
    ASSERT_TRUE(first > 0);
    /* Wait until first has ended, but leave it unreaped (WNOWAIT). */
    memset(&info, 0, sizeof info);
    ASSERT_SYSCALL(waitid(P_PID, (id_t)first, &info, WEXITED | WNOWAIT));

    second = start_blocked_child(2, &release);
    ASSERT_TRUE(second > 0);
    close(release); /* second may exit now; first is already a zombie */
    second_code = wait_for_child(second);
    if (second_code != 2) {
        kill_and_reap(first);
        kill_and_reap(second);
    }
    /* 1 here means the code of first: waitpid(-1, ...) or wait() took it. */
    ASSERT_EQ_INT(2, second_code);
    ASSERT_EQ_INT(1, wait_for_child(first));
}

static void test_fails_with_echild_for_a_process_that_is_not_a_child(void) {
    pid_t pid;
    /* Our parent is not our child. */
    ASSERT_ERRNO(wait_for_child(getppid()), ECHILD);
    /* A child can be waited for only once. */
    pid = start_child(0);
    ASSERT_TRUE(pid > 0);
    ASSERT_EQ_INT(pid, waitpid(pid, NULL, 0));
    ASSERT_ERRNO(wait_for_child(pid), ECHILD);
}

static void on_alarm(int sig) {
    (void)sig;
}

static void test_keeps_waiting_when_interrupted_by_a_signal(void) {
    struct sigaction sa;
    struct itimerval every_10ms, off;
    pid_t pid;
    int r, err;

    pid = fork();
    if (pid == 0) {
        struct timespec pause = {0, 100 * 1000 * 1000};
        nanosleep(&pause, NULL);
        _exit(6);
    }
    ASSERT_TRUE(pid > 0);

    /* SIGALRM every 10 ms while waiting. Its handler is installed without
     * SA_RESTART, so each one makes a blocked waitpid fail with EINTR. */
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_alarm;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0;
    sigaction(SIGALRM, &sa, NULL);
    memset(&every_10ms, 0, sizeof every_10ms);
    every_10ms.it_interval.tv_usec = 10000;
    every_10ms.it_value.tv_usec = 10000;
    setitimer(ITIMER_REAL, &every_10ms, NULL);

    errno = 0;
    r = wait_for_child(pid);
    err = errno;

    memset(&off, 0, sizeof off);
    setitimer(ITIMER_REAL, &off, NULL);
    if (r == -1) {
        kill_and_reap(pid);
        /* Usually EINTR: waitpid was interrupted and not called again. */
        ladder_report_syscall(__LINE__, "wait_for_child(pid)", err);
        return;
    }
    ASSERT_EQ_INT(6, r);
}

static void test_poll_child_returns_0_while_the_child_runs(void) {
    int release, result = -42, r, tries;
    pid_t pid = start_blocked_child(5, &release);
    ASSERT_TRUE(pid > 0);
    r = poll_child(pid, &result);
    if (r != 0 || result != -42) {
        close(release);
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(-42, result);

    /* Let it finish, then poll until it is seen to have ended. */
    close(release);
    for (tries = 0; (r = poll_child(pid, &result)) == 0 && tries < 5000; ++tries) {
        struct timespec pause = {0, 1000 * 1000};
        nanosleep(&pause, NULL);
    }
    if (r != 1) {
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(1, r);
    ASSERT_EQ_INT(5, result);
    /* poll_child waited for it, so there is nothing left to wait for. */
    ASSERT_ERRNO(waitpid(pid, NULL, WNOHANG), ECHILD);
}

static void test_poll_child_reports_an_ended_child(void) {
    siginfo_t info;
    int release, result = -42, r;
    pid_t pid = start_blocked_child(0, &release);
    ASSERT_TRUE(pid > 0);
    kill(pid, SIGTERM);
    memset(&info, 0, sizeof info);
    /* Wait until it has ended, but leave it unreaped (WNOWAIT). */
    waitid(P_PID, (id_t)pid, &info, WEXITED | WNOWAIT);
    close(release);
    r = poll_child(pid, &result);
    if (r != 1) {
        kill_and_reap(pid);
    }
    ASSERT_EQ_INT(1, r);
    ASSERT_EQ_INT(128 + SIGTERM, result);
    ASSERT_ERRNO(waitpid(pid, NULL, WNOHANG), ECHILD);
}

static void test_poll_child_fails_with_echild(void) {
    int result = -42;
    ASSERT_ERRNO(poll_child(getppid(), &result), ECHILD);
    ASSERT_EQ_INT(-42, result);
}

int main(void) {
    RUN_TEST(test_returns_zero_for_a_child_that_exited_with_zero,
             "returns 0 for a child that exited with 0");
    RUN_TEST(test_returns_the_exit_code, "returns the child's exit code");
    RUN_TEST(test_returns_128_plus_the_signal_for_a_killed_child,
             "returns 128 + the signal number for a killed child");
    RUN_TEST(test_waits_for_the_given_child_only,
             "waits for the given child only, not one that ended earlier");
    RUN_TEST(test_fails_with_echild_for_a_process_that_is_not_a_child,
             "fails with ECHILD for a process that is not a child, or was already waited for");
    RUN_TEST(test_keeps_waiting_when_interrupted_by_a_signal,
             "keeps waiting when waitpid is interrupted (EINTR)");
    RUN_TEST(test_poll_child_returns_0_while_the_child_runs,
             "poll_child returns 0 while the child runs, then 1 and its exit code");
    RUN_TEST(test_poll_child_reports_an_ended_child,
             "poll_child reports a child killed by a signal");
    RUN_TEST(test_poll_child_fails_with_echild, "poll_child fails with ECHILD for a non-child");
    return ladder_done();
}
