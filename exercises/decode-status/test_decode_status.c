#include "ladder.h"

#include <errno.h>
#include <signal.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "decode_status.h"

/* Run child_main in a child process and return the status waitpid reports. */
static int status_of(void (*child_main)(void)) {
    int status = -1;
    pid_t pid = fork();
    if (pid == 0) {
        child_main();
        _exit(99);
    }
    if (pid > 0) {
        while (waitpid(pid, &status, 0) == -1 && errno == EINTR) {
        }
    }
    return status;
}

/* A struct full of values no correct call would produce. */
static struct child_status sentinel(void) {
    struct child_status s;
    s.state = (enum child_state)42;
    s.exit_code = -42;
    s.signal = -42;
    s.core_dumped = -42;
    return s;
}

static void exit_0(void) { _exit(0); }
static void exit_3(void) { _exit(3); }
static void exit_137(void) { _exit(137); }
static void exit_255(void) { _exit(255); }
static void exit_300(void) { _exit(300); }
static void kill_myself(void) { raise(SIGKILL); }
static void terminate_myself(void) { raise(SIGTERM); }

static void abort_without_a_core_dump(void) {
    /* A process that is not "dumpable" never writes a core file, so this
     * test does not depend on how the machine handles core dumps. */
    prctl(PR_SET_DUMPABLE, 0, 0, 0, 0);
    abort();
}

static void test_decodes_a_normal_exit(void) {
    struct child_status s = sentinel();
    ASSERT_SYSCALL(decode_status(status_of(exit_0), &s));
    ASSERT_EQ_INT(CHILD_EXITED, s.state);
    ASSERT_EQ_INT(0, s.exit_code);
    ASSERT_EQ_INT(0, s.signal);
    ASSERT_EQ_INT(0, s.core_dumped);
}

static void test_decodes_exit_codes(void) {
    struct child_status s = sentinel();
    ASSERT_SYSCALL(decode_status(status_of(exit_3), &s));
    ASSERT_EQ_INT(CHILD_EXITED, s.state);
    ASSERT_EQ_INT(3, s.exit_code);
    ASSERT_SYSCALL(decode_status(status_of(exit_255), &s));
    ASSERT_EQ_INT(255, s.exit_code);
    /* 137 is just an exit code here, even though it looks like 128 + SIGKILL. */
    ASSERT_SYSCALL(decode_status(status_of(exit_137), &s));
    ASSERT_EQ_INT(CHILD_EXITED, s.state);
    ASSERT_EQ_INT(137, s.exit_code);
    ASSERT_EQ_INT(0, s.signal);
    /* Only the low 8 bits of an exit code survive: 300 % 256 == 44. */
    ASSERT_SYSCALL(decode_status(status_of(exit_300), &s));
    ASSERT_EQ_INT(44, s.exit_code);
}

static void test_decodes_a_child_killed_by_sigkill(void) {
    struct child_status s = sentinel();
    ASSERT_SYSCALL(decode_status(status_of(kill_myself), &s));
    ASSERT_EQ_INT(CHILD_KILLED, s.state);
    ASSERT_EQ_INT(SIGKILL, s.signal);
    ASSERT_EQ_INT(0, s.exit_code);
    ASSERT_EQ_INT(0, s.core_dumped);
}

static void test_decodes_a_child_killed_by_sigterm(void) {
    struct child_status s = sentinel();
    ASSERT_SYSCALL(decode_status(status_of(terminate_myself), &s));
    ASSERT_EQ_INT(CHILD_KILLED, s.state);
    ASSERT_EQ_INT(SIGTERM, s.signal);
    ASSERT_EQ_INT(0, s.exit_code);
    ASSERT_EQ_INT(0, s.core_dumped);
}

static void test_decodes_a_child_that_called_abort(void) {
    struct child_status s = sentinel();
    int status = status_of(abort_without_a_core_dump);
    ASSERT_SYSCALL(decode_status(status, &s));
    ASSERT_EQ_INT(CHILD_KILLED, s.state);
    ASSERT_EQ_INT(SIGABRT, s.signal);
    ASSERT_EQ_INT(0, s.core_dumped);
}

static void test_reports_whether_a_core_was_dumped(void) {
    struct child_status s = sentinel();
    /* Real core dumps depend on the machine's settings, so these statuses
     * are built by hand: on Linux, bit 0x80 is the "core dumped" flag next
     * to the signal number. */
    ASSERT_SYSCALL(decode_status(SIGSEGV | 0x80, &s));
    ASSERT_EQ_INT(CHILD_KILLED, s.state);
    ASSERT_EQ_INT(SIGSEGV, s.signal);
    ASSERT_EQ_INT(1, s.core_dumped);
    ASSERT_SYSCALL(decode_status(SIGQUIT, &s));
    ASSERT_EQ_INT(CHILD_KILLED, s.state);
    ASSERT_EQ_INT(SIGQUIT, s.signal);
    ASSERT_EQ_INT(0, s.core_dumped);
}

static void test_decodes_a_stopped_and_a_continued_child(void) {
    struct child_status s = sentinel();
    int fds[2], status = 0, r_stop, r_cont, r_exit;
    pid_t pid;
    char c;
    struct child_status stopped, continued, exited;

    ASSERT_SYSCALL(pipe(fds));
    pid = fork();
    if (pid == 0) {
        close(fds[1]);
        raise(SIGSTOP);
        /* Once continued, stay alive until the test closes the pipe. */
        while (read(fds[0], &c, 1) == -1 && errno == EINTR) {
        }
        _exit(4);
    }
    close(fds[0]);
    if (pid == -1) {
        close(fds[1]);
        ASSERT_SYSCALL(pid);
    }

    stopped = continued = exited = s;
    waitpid(pid, &status, WUNTRACED);
    r_stop = decode_status(status, &stopped);
    kill(pid, SIGCONT);
    waitpid(pid, &status, WCONTINUED);
    r_cont = decode_status(status, &continued);
    close(fds[1]);
    waitpid(pid, &status, 0);
    r_exit = decode_status(status, &exited);

    ASSERT_EQ_INT(0, r_stop);
    ASSERT_EQ_INT(CHILD_STOPPED, stopped.state);
    ASSERT_EQ_INT(SIGSTOP, stopped.signal);
    ASSERT_EQ_INT(0, stopped.exit_code);
    ASSERT_EQ_INT(0, stopped.core_dumped);
    ASSERT_EQ_INT(0, r_cont);
    ASSERT_EQ_INT(CHILD_CONTINUED, continued.state);
    ASSERT_EQ_INT(0, continued.signal);
    ASSERT_EQ_INT(0, continued.exit_code);
    ASSERT_EQ_INT(0, continued.core_dumped);
    ASSERT_EQ_INT(0, r_exit);
    ASSERT_EQ_INT(CHILD_EXITED, exited.state);
    ASSERT_EQ_INT(4, exited.exit_code);

    /* SIGSTOP is not the only stop signal: Ctrl-Z sends SIGTSTP. This
     * status is built by hand: on Linux, a "stopped" status is 0x7f with
     * the signal number in bits 8-15. */
    ASSERT_SYSCALL(decode_status((SIGTSTP << 8) | 0x7f, &s));
    ASSERT_EQ_INT(CHILD_STOPPED, s.state);
    ASSERT_EQ_INT(SIGTSTP, s.signal);
    ASSERT_EQ_INT(0, s.exit_code);
}

static void test_rejects_a_value_that_is_not_a_wait_status(void) {
    struct child_status s = sentinel();
    /* -1 is what waitpid returns on failure, not a status it stores. */
    ASSERT_ERRNO(decode_status(-1, &s), EINVAL);
    /* *out must be left exactly as it was. */
    ASSERT_EQ_INT(42, s.state);
    ASSERT_EQ_INT(-42, s.exit_code);
    ASSERT_EQ_INT(-42, s.signal);
    ASSERT_EQ_INT(-42, s.core_dumped);
}

int main(void) {
    RUN_TEST(test_decodes_a_normal_exit, "decodes a normal exit with code 0");
    RUN_TEST(test_decodes_exit_codes, "decodes exit codes, including 137 and 300");
    RUN_TEST(test_decodes_a_child_killed_by_sigkill, "decodes a child killed by SIGKILL");
    RUN_TEST(test_decodes_a_child_killed_by_sigterm, "decodes a child killed by SIGTERM");
    RUN_TEST(test_decodes_a_child_that_called_abort, "decodes a child that called abort()");
    RUN_TEST(test_reports_whether_a_core_was_dumped, "reports whether a core was dumped");
    RUN_TEST(test_decodes_a_stopped_and_a_continued_child,
             "decodes a stopped child, then a continued one");
    RUN_TEST(test_rejects_a_value_that_is_not_a_wait_status,
             "fails with EINVAL for a value that is not a wait status");
    return ladder_done();
}
