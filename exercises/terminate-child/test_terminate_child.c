#include "ladder.h"

#include <errno.h>
#include <signal.h>
#include <string.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "terminate_child.h"

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = ms / 1000;
    pause.tv_nsec = (ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL);
}

static double elapsed_ms(double start) {
    return (ladder_now() - start) * 1000.0;
}

/* How the child started by start_child reacts to SIGTERM. */
enum behavior {
    DIES,         /* default action: SIGTERM ends it */
    CLEANS_UP,    /* a handler; it takes 200 ms to clean up, then exits with 0 */
    IGNORES,      /* SIG_IGN: only SIGKILL ends it */
    EXITS_AT_ONCE /* does not wait for any signal: exits with status 7 */
};

static volatile sig_atomic_t got_sigterm;

static void on_sigterm(int sig) {
    (void)sig;
    got_sigterm = 1;
}

static void run_child(enum behavior how, int ready_fd) {
    struct sigaction sa;
    sigset_t term, old;

    memset(&sa, 0, sizeof sa);
    sigemptyset(&sa.sa_mask);
    if (how == EXITS_AT_ONCE) {
        _exit(7);
    }
    if (how == IGNORES) {
        sa.sa_handler = SIG_IGN;
        sigaction(SIGTERM, &sa, NULL);
    }
    if (how == CLEANS_UP) {
        /* SIGTERM stays blocked except inside sigsuspend, so it cannot
         * arrive between checking got_sigterm and going to sleep. */
        sigemptyset(&term);
        sigaddset(&term, SIGTERM);
        sigprocmask(SIG_BLOCK, &term, &old);
        sa.sa_handler = on_sigterm;
        sigaction(SIGTERM, &sa, NULL);
    }
    /* Tell the parent the child is ready for its signal. */
    if (write(ready_fd, "r", 1) != 1) {
        _exit(99);
    }
    close(ready_fd);
    if (how == CLEANS_UP) {
        while (!got_sigterm) {
            sigsuspend(&old);
        }
        sleep_ms(200);
        ladder_write_file("cleaned-up", "yes\n");
        _exit(0);
    }
    for (;;) {
        pause();
    }
}

/* Fork a child that behaves as asked; return once it is ready. */
static pid_t start_child(enum behavior how) {
    int ready[2];
    char c;
    pid_t pid;
    if (pipe(ready) == -1) {
        return -1;
    }
    pid = fork();
    if (pid == 0) {
        close(ready[0]);
        run_child(how, ready[1]);
    }
    close(ready[1]);
    if (pid > 0 && how != EXITS_AT_ONCE && read(ready[0], &c, 1) != 1) {
        pid = -1;
    }
    close(ready[0]);
    return pid;
}

/* True if pid is gone and was reaped. Otherwise kills and reaps it, so a
 * failing test leaves nothing behind, and returns false. */
static int was_reaped(pid_t pid) {
    if (waitpid(pid, NULL, WNOHANG) == -1 && errno == ECHILD) {
        return 1;
    }
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
    return 0;
}

static void test_stops_a_child_that_does_not_handle_sigterm(void) {
    int status = 0, r;
    double start;
    pid_t pid = start_child(DIES);
    ASSERT_SYSCALL(pid);
    start = ladder_now();
    r = terminate_child(pid, 3000, &status);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(0, r);
    ASSERT_TRUE(WIFSIGNALED(status));
    ASSERT_EQ_STR("SIGTERM", ladder_signal_name(WTERMSIG(status)));
    /* It returned when the child was gone, not after the whole 3 seconds. */
    ASSERT_TRUE(elapsed_ms(start) < 2000);
}

static void test_lets_a_child_clean_up_and_exit(void) {
    int status = -1, r;
    pid_t pid = start_child(CLEANS_UP);
    ASSERT_SYSCALL(pid);
    r = terminate_child(pid, 3000, &status);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(0, r);
    ASSERT_TRUE(WIFEXITED(status));
    ASSERT_EQ_INT(0, WEXITSTATUS(status));
    ASSERT_FILE_EQ("cleaned-up", "yes\n");
}

static void test_kills_a_child_that_ignores_sigterm(void) {
    int status = 0, r;
    double start, waited;
    pid_t pid = start_child(IGNORES);
    ASSERT_SYSCALL(pid);
    start = ladder_now();
    r = terminate_child(pid, 200, &status);
    waited = elapsed_ms(start);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(1, r);
    ASSERT_TRUE(WIFSIGNALED(status));
    ASSERT_EQ_STR("SIGKILL", ladder_signal_name(WTERMSIG(status)));
    /* SIGKILL only after the 200 ms grace period. */
    ASSERT_TRUE(waited >= 180);
}

static void test_kills_at_once_with_a_grace_period_of_0(void) {
    int status = 0, r;
    pid_t pid = start_child(IGNORES);
    ASSERT_SYSCALL(pid);
    r = terminate_child(pid, 0, &status);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(1, r);
    ASSERT_TRUE(WIFSIGNALED(status));
    ASSERT_EQ_STR("SIGKILL", ladder_signal_name(WTERMSIG(status)));
}

static void test_reaps_a_child_that_already_exited(void) {
    int status = 0, r;
    siginfo_t info;
    pid_t pid = start_child(EXITS_AT_ONCE);
    ASSERT_SYSCALL(pid);
    /* Wait until it has exited, without reaping it (WNOWAIT): a zombie. */
    memset(&info, 0, sizeof info);
    ASSERT_SYSCALL(waitid(P_PID, (id_t)pid, &info, WEXITED | WNOWAIT));
    r = terminate_child(pid, 1000, &status);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(0, r);
    ASSERT_TRUE(WIFEXITED(status));
    ASSERT_EQ_INT(7, WEXITSTATUS(status));
}

static void test_accepts_a_null_status(void) {
    int r;
    pid_t pid = start_child(DIES);
    ASSERT_SYSCALL(pid);
    r = terminate_child(pid, 3000, NULL);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(0, r);
}

static void test_fails_with_echild_for_a_process_that_is_not_a_child(void) {
    int status = 0;
    /* The test process itself is not its own child. Sending it SIGTERM
     * anyway would end this test right here. */
    ASSERT_ERRNO(terminate_child(getpid(), 100, &status), ECHILD);
}

static void test_fails_with_echild_for_a_child_already_waited_for(void) {
    int status = 0;
    pid_t pid = start_child(EXITS_AT_ONCE);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, waitpid(pid, &status, 0));
    /* Its pid is free now and could belong to another process soon. */
    ASSERT_ERRNO(terminate_child(pid, 100, &status), ECHILD);
}

static void test_leaves_other_children_alone(void) {
    int status = 0, other_status = 0, r;
    siginfo_t info;
    pid_t other, pid, found;
    /* Another child that has exited and waits to be reaped by its owner. */
    other = start_child(EXITS_AT_ONCE);
    ASSERT_SYSCALL(other);
    memset(&info, 0, sizeof info);
    ASSERT_SYSCALL(waitid(P_PID, (id_t)other, &info, WEXITED | WNOWAIT));
    pid = start_child(DIES);
    if (pid == -1) {
        waitpid(other, NULL, 0);
    }
    ASSERT_SYSCALL(pid);
    r = terminate_child(pid, 3000, &status);
    found = waitpid(other, &other_status, WNOHANG);
    ASSERT_TRUE(was_reaped(pid));
    ASSERT_EQ_INT(0, r);
    ASSERT_TRUE(WIFSIGNALED(status));
    ASSERT_EQ_STR("SIGTERM", ladder_signal_name(WTERMSIG(status)));
    /* The other child was not reaped by terminate_child: wait for pid
     * itself, never for -1 (any child). */
    ASSERT_EQ_INT(other, found);
    ASSERT_TRUE(WIFEXITED(other_status));
    ASSERT_EQ_INT(7, WEXITSTATUS(other_status));
}

static void test_fails_with_einval_for_pid_0(void) {
    int status = 0;
    /* kill(0, SIGTERM) would signal the whole process group. (This test
     * runs in a process group of its own, so a mistake ends only it.) */
    ASSERT_ERRNO(terminate_child(0, 100, &status), EINVAL);
}

static void test_fails_with_einval_for_a_negative_pid(void) {
    int status = 0;
    /* kill(-pgid, SIGTERM) would signal the whole process group pgid, and
     * kill(-1, SIGTERM) every process you may signal. This test uses its
     * own group, so a mistake ends only this test. */
    ASSERT_ERRNO(terminate_child(-getpgrp(), 100, &status), EINVAL);
}

int main(void) {
    RUN_TEST(test_stops_a_child_that_does_not_handle_sigterm,
             "stops a child with SIGTERM and returns as soon as it is gone");
    RUN_TEST(test_lets_a_child_clean_up_and_exit,
             "lets a child that handles SIGTERM clean up and exit");
    RUN_TEST(test_kills_a_child_that_ignores_sigterm,
             "kills a child that ignores SIGTERM with SIGKILL after the grace period");
    RUN_TEST(test_kills_at_once_with_a_grace_period_of_0,
             "sends SIGKILL at once when the grace period is 0");
    RUN_TEST(test_reaps_a_child_that_already_exited, "reaps a child that had already exited");
    RUN_TEST(test_accepts_a_null_status, "accepts NULL for status");
    RUN_TEST(test_leaves_other_children_alone,
             "waits for that child only and leaves other children alone");
    RUN_TEST(test_fails_with_echild_for_a_process_that_is_not_a_child,
             "fails with ECHILD, and sends no signal, for a process that is not a child");
    RUN_TEST(test_fails_with_echild_for_a_child_already_waited_for,
             "fails with ECHILD for a child that was already waited for");
    RUN_TEST(test_fails_with_einval_for_pid_0, "fails with EINVAL, and sends no signal, for pid 0");
    RUN_TEST(test_fails_with_einval_for_a_negative_pid,
             "fails with EINVAL, and sends no signal, for a negative pid");
    return ladder_done();
}
