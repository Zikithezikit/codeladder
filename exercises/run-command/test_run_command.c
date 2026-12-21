#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/time.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "run_command.h"

/*
 * run_command, called so that only the test's own process comes back. A
 * child that returns from it after a failed exec (instead of ending with
 * _exit(127)) leaves a mark for the parent's assertions and stops at once,
 * before it can run the rest of the test as a second copy.
 */
static int checked_run_command(char *const argv[]) {
    pid_t me = getpid();
    int r = run_command(argv);
    if (getpid() != me) {
        int fd = open("escaped-child", O_WRONLY | O_CREAT, 0644);
        if (fd != -1) {
            close(fd);
        }
        _exit(0);
    }
    return r;
}

/* True if a child came back from run_command after a failed exec. It is
 * checked before the return value: such a child makes the parent see a
 * wrong exit code, which would hide the real mistake. */
static int a_child_returned_from_run_command(void) {
    return access("escaped-child", F_OK) == 0;
}

static void test_returns_0_when_the_program_succeeds(void) {
    char *argv[] = {"true", NULL};
    ASSERT_EQ_INT(0, checked_run_command(argv));
}

static void test_returns_1_when_the_program_fails(void) {
    char *argv[] = {"false", NULL};
    ASSERT_EQ_INT(1, checked_run_command(argv));
}

static void test_returns_the_exit_code(void) {
    char *argv[] = {"sh", "-c", "exit 42", NULL};
    ASSERT_EQ_INT(42, checked_run_command(argv));
}

static void test_passes_the_arguments(void) {
    char *argv[] = {"sh", "-c", "echo \"$1|$2|$#\" > out.txt", "sh", "hello world", "2nd", NULL};
    ASSERT_EQ_INT(0, checked_run_command(argv));
    /* "hello world" stays one argument: there is no shell splitting words. */
    ASSERT_FILE_EQ("out.txt", "hello world|2nd|2\n");
}

static void test_runs_a_program_given_by_path(void) {
    char *argv[] = {"/bin/sh", "-c", "exit 3", NULL};
    ASSERT_EQ_INT(3, checked_run_command(argv));
}

static void test_returns_127_for_a_missing_program(void) {
    char *argv[] = {"no-such-program-anywhere", NULL};
    char *argv2[] = {"./no-such-file", NULL};
    int in_path = checked_run_command(argv);
    int by_path = checked_run_command(argv2);
    ASSERT_FALSE(a_child_returned_from_run_command());
    ASSERT_EQ_INT(127, in_path);
    ASSERT_EQ_INT(127, by_path);
}

static void test_returns_127_for_a_file_that_is_not_executable(void) {
    char *argv[] = {"./data.txt", NULL};
    int r;
    ladder_write_file("data.txt", "just data\n");
    r = checked_run_command(argv);
    ASSERT_FALSE(a_child_returned_from_run_command());
    ASSERT_EQ_INT(127, r);
}

static void test_failed_exec_does_not_flush_the_parents_stdio_buffers(void) {
    char *argv[] = {"no-such-program-anywhere", NULL};
    FILE *log = fopen("log.txt", "w");
    int r;
    ASSERT_NOT_NULL(log);
    /* This text sits in log's buffer; the child gets a copy of the buffer. */
    fputs("written once\n", log);
    r = checked_run_command(argv);
    fclose(log);
    ASSERT_FALSE(a_child_returned_from_run_command());
    ASSERT_EQ_INT(127, r);
    /* Twice means the child flushed its copy of the buffer: exit, not _exit. */
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_returns_128_plus_the_signal_for_a_killed_program(void) {
    char *kill9[] = {"sh", "-c", "kill -KILL $$", NULL};
    char *kill15[] = {"sh", "-c", "kill -TERM $$", NULL};
    ASSERT_EQ_INT(128 + SIGKILL, checked_run_command(kill9));
    ASSERT_EQ_INT(128 + SIGTERM, checked_run_command(kill15));
}

static void on_alarm(int sig) {
    (void)sig;
}

static void test_keeps_waiting_when_interrupted_by_a_signal(void) {
    char *argv[] = {"sh", "-c", "sleep 0.2; exit 5", NULL};
    struct sigaction sa;
    struct itimerval every_10ms, off;
    int r;

    /* SIGALRM every 10 ms while waiting. Its handler is installed without
     * SA_RESTART, so each one makes a blocked waitpid fail with EINTR. The
     * first one comes after 50 ms: a signal that arrives while fork is
     * still copying the process makes the kernel start the fork over,
     * and on a slow machine that could happen again and again. */
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_alarm;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0;
    sigaction(SIGALRM, &sa, NULL);
    memset(&every_10ms, 0, sizeof every_10ms);
    every_10ms.it_interval.tv_usec = 10000;
    every_10ms.it_value.tv_usec = 50000;
    setitimer(ITIMER_REAL, &every_10ms, NULL);

    r = checked_run_command(argv);

    memset(&off, 0, sizeof off);
    setitimer(ITIMER_REAL, &off, NULL);
    if (r == -1) {
        /* Gave up on EINTR: collect the child here so it does not linger. */
        while (waitpid(-1, NULL, 0) > 0 || errno == EINTR) {
        }
    }
    ASSERT_EQ_INT(5, r);
}

static void test_fails_with_eagain_when_fork_fails(void) {
    char *argv[] = {"true", NULL};
    struct rlimit limit;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &limit));
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    ASSERT_ERRNO(checked_run_command(argv), EAGAIN);
}

int main(void) {
    RUN_TEST(test_returns_0_when_the_program_succeeds, "returns 0 when the program succeeds");
    RUN_TEST(test_returns_1_when_the_program_fails, "returns 1 when the program fails");
    RUN_TEST(test_returns_the_exit_code, "returns the program's exit code");
    RUN_TEST(test_passes_the_arguments, "passes the arguments unchanged");
    RUN_TEST(test_runs_a_program_given_by_path, "runs a program given by path");
    RUN_TEST(test_returns_127_for_a_missing_program, "returns 127 for a missing program");
    RUN_TEST(test_returns_127_for_a_file_that_is_not_executable,
             "returns 127 for a file that is not executable");
    RUN_TEST(test_failed_exec_does_not_flush_the_parents_stdio_buffers,
             "a failed exec ends the child with _exit, without flushing stdio buffers");
    RUN_TEST(test_returns_128_plus_the_signal_for_a_killed_program,
             "returns 128 + the signal number for a killed program");
    RUN_TEST(test_keeps_waiting_when_interrupted_by_a_signal,
             "keeps waiting when waitpid is interrupted (EINTR)");
    RUN_TEST(test_fails_with_eagain_when_fork_fails, "fails with EAGAIN when fork fails");
    return ladder_done();
}
