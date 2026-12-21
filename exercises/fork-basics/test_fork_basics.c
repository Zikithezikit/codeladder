#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "fork_basics.h"

/*
 * The functions under test, called so that only the test's own process
 * comes back. A child that returns from them (instead of ending with
 * _exit) leaves a mark for the parent's assertions and stops at once,
 * before it can run the rest of the test as a second copy.
 */
static void stop_escaped_child(pid_t parent) {
    if (getpid() != parent) {
        int fd = open("escaped-child", O_WRONLY | O_CREAT, 0644);
        if (fd != -1) {
            close(fd);
        }
        _exit(0);
    }
}

static pid_t checked_spawn_child(int exit_code) {
    pid_t me = getpid();
    pid_t r = spawn_child(exit_code);
    stop_escaped_child(me);
    return r;
}

static pid_t checked_fork_and_report(const char *path) {
    pid_t me = getpid();
    pid_t r = fork_and_report(path);
    stop_escaped_child(me);
    return r;
}

static int child_did_not_return(void) {
    return access("escaped-child", F_OK) == -1;
}

/* Wait for pid and return its exit code, or -1 if it did not exit normally. */
static int wait_for_exit_code(pid_t pid) {
    int status;
    if (waitpid(pid, &status, 0) != pid || !WIFEXITED(status)) {
        return -1;
    }
    return WEXITSTATUS(status);
}

static void test_spawn_child_returns_the_child_pid(void) {
    pid_t me = getpid();
    pid_t pid = checked_spawn_child(0);
    ASSERT_TRUE(pid > 0);
    ASSERT_TRUE(pid != me);
    ASSERT_EQ_INT(0, wait_for_exit_code(pid));
}

static void test_spawn_child_exits_with_the_given_code(void) {
    static const int codes[] = {7, 42, 255};
    size_t i;
    for (i = 0; i < sizeof codes / sizeof codes[0]; ++i) {
        pid_t pid = checked_spawn_child(codes[i]);
        ASSERT_TRUE(pid > 0);
        ASSERT_EQ_INT(codes[i], wait_for_exit_code(pid));
    }
}

static void test_spawn_child_returns_only_in_the_parent(void) {
    pid_t pid = checked_spawn_child(3);
    ASSERT_TRUE(pid > 0);
    wait_for_exit_code(pid);
    ASSERT_TRUE(child_did_not_return());
}

static void test_spawn_child_does_not_flush_the_parents_stdio_buffers(void) {
    pid_t pid;
    FILE *log = fopen("log.txt", "w");
    ASSERT_NOT_NULL(log);
    /* This text sits in log's buffer; the child gets a copy of the buffer. */
    fputs("written once\n", log);
    pid = checked_spawn_child(0);
    if (pid > 0) {
        wait_for_exit_code(pid);
    }
    fclose(log);
    ASSERT_TRUE(pid > 0);
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_fork_and_report_writes_both_lines_in_order(void) {
    char expected[200];
    pid_t me = getpid();
    pid_t pid;
    ASSERT_SYSCALL(pid = checked_fork_and_report("report.txt"));
    ASSERT_TRUE(pid > 0);
    ASSERT_TRUE(pid != me);
    snprintf(expected, sizeof expected, "child pid=%d ppid=%d\nparent pid=%d child=%d\n",
             (int)pid, (int)me, (int)me, (int)pid);
    ASSERT_FILE_EQ("report.txt", expected);
}

static void test_fork_and_report_replaces_an_old_file(void) {
    char expected[200];
    pid_t me = getpid(), pid;
    ladder_write_file("report.txt", "old contents that must disappear\n");
    ASSERT_SYSCALL(pid = checked_fork_and_report("report.txt"));
    ASSERT_TRUE(pid > 0);
    snprintf(expected, sizeof expected, "child pid=%d ppid=%d\nparent pid=%d child=%d\n",
             (int)pid, (int)me, (int)me, (int)pid);
    ASSERT_FILE_EQ("report.txt", expected);
}

static void test_fork_and_report_does_not_flush_the_parents_stdio_buffers(void) {
    pid_t pid;
    int err;
    FILE *log = fopen("log.txt", "w");
    ASSERT_NOT_NULL(log);
    fputs("written once\n", log);
    errno = 0;
    pid = checked_fork_and_report("report.txt");
    err = errno;
    fclose(log);
    if (pid == -1) {
        ladder_report_syscall(__LINE__, "fork_and_report(\"report.txt\")", err);
        return;
    }
    ASSERT_TRUE(pid > 0);
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_fork_and_report_waits_for_its_child(void) {
    pid_t pid;
    ASSERT_SYSCALL(pid = checked_fork_and_report("report.txt"));
    ASSERT_TRUE(pid > 0);
    /* Already waited for: it is no longer our child to wait for. */
    ASSERT_ERRNO(waitpid(pid, NULL, WNOHANG), ECHILD);
    ASSERT_TRUE(child_did_not_return());
}

static void test_fork_and_report_fails_when_the_file_cannot_be_created(void) {
    ASSERT_ERRNO(checked_fork_and_report("no/such/dir/report.txt"), ENOENT);
    /* The child was still created, and must have been waited for. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
    ASSERT_TRUE(child_did_not_return());
}

int main(void) {
    RUN_TEST(test_spawn_child_returns_the_child_pid, "spawn_child returns the child's pid");
    RUN_TEST(test_spawn_child_exits_with_the_given_code,
             "spawn_child's child exits with the given code");
    RUN_TEST(test_spawn_child_returns_only_in_the_parent,
             "spawn_child's child never returns from the function");
    RUN_TEST(test_spawn_child_does_not_flush_the_parents_stdio_buffers,
             "spawn_child's child does not flush the parent's stdio buffers");
    RUN_TEST(test_fork_and_report_writes_both_lines_in_order,
             "fork_and_report writes the child's line, then the parent's");
    RUN_TEST(test_fork_and_report_replaces_an_old_file,
             "fork_and_report replaces an existing file");
    RUN_TEST(test_fork_and_report_does_not_flush_the_parents_stdio_buffers,
             "fork_and_report's child does not flush the parent's stdio buffers");
    RUN_TEST(test_fork_and_report_waits_for_its_child,
             "fork_and_report waits for its child, which does not return");
    RUN_TEST(test_fork_and_report_fails_when_the_file_cannot_be_created,
             "fork_and_report fails with ENOENT when the file cannot be created");
    return ladder_done();
}
