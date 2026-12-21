#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include "capture_output.h"


/* Number of open file descriptors in this process. */
static int count_open_fds(void) {
    DIR *d = opendir("/proc/self/fd");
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
    return n - 1; /* the directory stream's own descriptor */
}

/* Create a file of size bytes of varied text; returns its contents. */
static char *make_big_file(const char *path, size_t size) {
    char *data = malloc(size);
    size_t i;
    FILE *f;
    for (i = 0; i < size; ++i) {
        data[i] = (i % 64 == 63) ? '\n' : (char)('a' + (i * 7) % 26);
    }
    f = fopen(path, "w");
    fwrite(data, 1, size, f);
    fclose(f);
    return data;
}

static void test_captures_the_output_of_echo(void) {
    char *argv[] = {"echo", "hello", "world", NULL};
    char buf[64];
    int status = -1;
    ssize_t n;
    ASSERT_SYSCALL(n = capture_output(argv, buf, sizeof buf, &status));
    ASSERT_EQ_MEM("hello world\n", 12, buf, n);
    ASSERT_EQ_INT(0, status);
}

static void test_passes_the_arguments_unchanged(void) {
    char *argv[] = {"printf", "[%s] [%s]", "two words", "", NULL};
    char buf[64];
    ssize_t n;
    ASSERT_SYSCALL(n = capture_output(argv, buf, sizeof buf, NULL));
    ASSERT_EQ_MEM("[two words] []", 14, buf, n);
}

static void test_reports_the_exit_status_of_the_command(void) {
    char *argv[] = {"sh", "-c", "printf partial; exit 3", NULL};
    char buf[64];
    int status = -1;
    ssize_t n;
    ASSERT_SYSCALL(n = capture_output(argv, buf, sizeof buf, &status));
    ASSERT_EQ_MEM("partial", 7, buf, n);
    ASSERT_EQ_INT(3, status);
}

static void test_reports_a_command_killed_by_a_signal(void) {
    char *argv[] = {"sh", "-c", "kill -TERM $$", NULL};
    char buf[64];
    int status = -1;
    ASSERT_EQ_INT(0, capture_output(argv, buf, sizeof buf, &status));
    ASSERT_EQ_INT(128 + SIGTERM, status);
}

static void test_captures_output_larger_than_the_pipe_buffer(void) {
    size_t size = 300 * 1000;
    char *data = make_big_file("big.txt", size);
    char *buf = malloc(size + 100);
    char *argv[] = {"cat", "big.txt", NULL};
    ssize_t n;
    ASSERT_SYSCALL(n = capture_output(argv, buf, size + 100, NULL));
    ASSERT_EQ_INT(size, n);
    ASSERT_TRUE(memcmp(data, buf, size) == 0);
    free(buf);
    free(data);
}

/* A shell script that prints 300 KiB (300 x 1024 bytes of "0123456789abcdef")
 * with the shell's own printf, so the pipe keeps its default size. */
#define PRINT_300_KIB                                                        \
    "s=0123456789abcdef; for k in 1 2 3 4 5 6; do s=$s$s; done; "            \
    "i=0; while [ $i -lt 300 ]; do printf %s \"$s\"; i=$((i + 1)); done"

static void test_reads_everything_even_when_the_buffer_is_small(void) {
    char *argv[] = {"sh", "-c", PRINT_300_KIB, NULL};
    char buf[17];
    int status = -1;
    memset(buf, '#', sizeof buf);
    /* The command writes far more than the pipe holds. If you stop reading
     * when buf is full, it blocks forever in write() and waitpid() never
     * returns. */
    ASSERT_EQ_INT(300 * 1024, capture_output(argv, buf, 16, &status));
    ASSERT_EQ_MEM("0123456789abcdef", 16, buf, 16);
    ASSERT_EQ_INT('#', buf[16]); /* nothing stored past size */
    ASSERT_EQ_INT(0, status);
}

static void test_leaves_standard_error_alone(void) {
    char *argv[] = {"sh", "-c", "echo to-stdout; echo to-stderr >&2", NULL};
    char buf[64];
    ssize_t n;
    int saved_stderr = dup(2), saved_errno;
    int err = open("stderr.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    dup2(err, 2);
    close(err);
    errno = 0;
    n = capture_output(argv, buf, sizeof buf, NULL);
    saved_errno = errno;
    dup2(saved_stderr, 2);
    close(saved_stderr);
    ASSERT_SAVED_SYSCALL(n, saved_errno, "capture_output(argv, buf, sizeof buf, NULL)");
    ASSERT_EQ_MEM("to-stdout\n", 10, buf, n);
    ASSERT_FILE_EQ("stderr.txt", "to-stderr\n");
}

/* A shell script that prints how many of its descriptors lead to the same
 * pipe as its standard output (both ends of a pipe count). */
#define COUNT_STDOUT_PIPE_FDS                                                \
    "out=$(readlink /proc/$$/fd/1); n=0; "                                   \
    "for f in /proc/$$/fd/*; do "                                            \
    "if [ \"$(readlink $f)\" = \"$out\" ]; then n=$((n + 1)); fi; "          \
    "done; echo $n"

static void test_the_command_gets_only_its_standard_output(void) {
    char *argv[] = {"sh", "-c", COUNT_STDOUT_PIPE_FDS, NULL};
    char buf[64];
    ssize_t n;
    /* After dup2, the child must close both original pipe ends: the
     * command should hold exactly one descriptor for the pipe, fd 1. */
    ASSERT_SYSCALL(n = capture_output(argv, buf, sizeof buf, NULL));
    ASSERT_EQ_MEM("1\n", 2, buf, n);
}

static void test_a_missing_program_exits_with_127(void) {
    char *argv[] = {"no-such-program-codeladder", NULL};
    char buf[64];
    int status = -1;
    /* Unflushed stdio output. A child that ends with exit() instead of
     * _exit() after a failed exec flushes it a second time. */
    FILE *pending = fopen("log.txt", "w");
    ssize_t n;
    fputs("written once\n", pending);
    n = capture_output(argv, buf, sizeof buf, &status);
    fclose(pending);
    ASSERT_EQ_INT(0, n);
    ASSERT_EQ_INT(127, status);
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_waits_for_the_command_and_closes_the_pipe(void) {
    char *argv[] = {"echo", "done", NULL};
    char buf[64];
    int before = count_open_fds();
    ASSERT_EQ_INT(5, capture_output(argv, buf, sizeof buf, NULL));
    ASSERT_EQ_INT(before, count_open_fds());
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

/* Run capture_output with no free file descriptor left, so pipe() fails. */
static ssize_t capture_without_free_fds(void) {
    char *argv[] = {"echo", "never", NULL};
    char buf[64];
    struct rlimit old, low;
    int lowest = dup(0), saved;
    ssize_t r;
    close(lowest);
    getrlimit(RLIMIT_NOFILE, &old);
    low = old;
    low.rlim_cur = (rlim_t)lowest; /* every descriptor below this one is in use */
    setrlimit(RLIMIT_NOFILE, &low);
    errno = 0;
    r = capture_output(argv, buf, sizeof buf, NULL);
    saved = errno;
    setrlimit(RLIMIT_NOFILE, &old);
    errno = saved;
    return r;
}

static void test_fails_with_emfile_when_no_descriptors_are_left(void) {
    ASSERT_ERRNO(capture_without_free_fds(), EMFILE);
    /* No child was started. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_fails_with_eagain_when_fork_fails(void) {
    char *argv[] = {"echo", "never", NULL};
    char buf[64];
    struct rlimit old, limit;
    int before = count_open_fds(), err;
    ssize_t r;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &old));
    limit = old;
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    errno = 0;
    r = capture_output(argv, buf, sizeof buf, NULL);
    err = errno;
    setrlimit(RLIMIT_NPROC, &old);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EAGAIN, err);
    /* Both ends of the pipe were closed again. */
    ASSERT_EQ_INT(before, count_open_fds());
}

int main(void) {
    RUN_TEST(test_captures_the_output_of_echo, "captures the output of echo");
    RUN_TEST(test_passes_the_arguments_unchanged, "passes the arguments unchanged");
    RUN_TEST(test_reports_the_exit_status_of_the_command,
             "reports the command's exit status");
    RUN_TEST(test_reports_a_command_killed_by_a_signal,
             "reports a command killed by a signal");
    RUN_TEST(test_captures_output_larger_than_the_pipe_buffer,
             "captures 300 KB of output, more than the pipe buffer holds");
    RUN_TEST(test_reads_everything_even_when_the_buffer_is_small,
             "keeps reading when buf is full, and returns the total size");
    RUN_TEST(test_leaves_standard_error_alone, "leaves standard error alone");
    RUN_TEST(test_the_command_gets_only_its_standard_output,
             "the command holds no other descriptor for the pipe");
    RUN_TEST(test_a_missing_program_exits_with_127,
             "a program that cannot be run exits with status 127");
    RUN_TEST(test_waits_for_the_command_and_closes_the_pipe,
             "waits for the command and closes the pipe");
    RUN_TEST(test_fails_with_emfile_when_no_descriptors_are_left,
             "fails with EMFILE when no file descriptors are left");
    RUN_TEST(test_fails_with_eagain_when_fork_fails,
             "fails with EAGAIN when fork() fails, and closes both ends of the pipe");
    return ladder_done();
}
