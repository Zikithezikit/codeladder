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

#include "pipeline.h"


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

/* Run the pipeline with standard output sent to the file "out.txt". */
static int run_to_file(char *const cmd1[], char *const cmd2[]) {
    int saved_stdout, out, r, saved_errno;
    fflush(stdout);
    saved_stdout = dup(STDOUT_FILENO);
    out = open("out.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    dup2(out, STDOUT_FILENO);
    close(out);
    errno = 0;
    r = run_pipeline(cmd1, cmd2);
    saved_errno = errno;
    dup2(saved_stdout, STDOUT_FILENO);
    close(saved_stdout);
    errno = saved_errno;
    return r;
}

static void test_connects_the_output_of_one_command_to_the_next(void) {
    char *cmd1[] = {"printf", "hello, pipe\n", NULL};
    char *cmd2[] = {"tr", "a-z", "A-Z", NULL};
    int status;
    ASSERT_SYSCALL(status = run_to_file(cmd1, cmd2));
    ASSERT_FILE_EQ("out.txt", "HELLO, PIPE\n");
    ASSERT_EQ_INT(0, status);
}

static void test_the_second_command_sees_end_of_file(void) {
    /* sort prints nothing until its input ends, so this finishes only if
     * every copy of the pipe's write end is closed once printf is done. */
    char *cmd1[] = {"printf", "pear\napple\nfig\n", NULL};
    char *cmd2[] = {"sort", NULL};
    ASSERT_SYSCALL(run_to_file(cmd1, cmd2));
    ASSERT_FILE_EQ("out.txt", "apple\nfig\npear\n");
}

static void test_returns_the_status_of_the_last_command(void) {
    char *cmd1[] = {"true", NULL};
    char *cmd2[] = {"sh", "-c", "cat; exit 3", NULL};
    int status;
    ASSERT_SYSCALL(status = run_to_file(cmd1, cmd2));
    ASSERT_EQ_INT(3, status);
}

static void test_ignores_the_status_of_the_first_command(void) {
    char *cmd1[] = {"sh", "-c", "echo first; exit 5", NULL};
    char *cmd2[] = {"cat", NULL};
    /* Here the first command ends last: yes runs until head is gone, and
     * then the shell still sleeps a little. */
    char *slow1[] = {"sh", "-c", "yes; sleep 0.1; exit 5", NULL};
    char *head[] = {"head", "-n", "1", NULL};
    int status;
    ASSERT_SYSCALL(status = run_to_file(cmd1, cmd2));
    ASSERT_FILE_EQ("out.txt", "first\n");
    ASSERT_EQ_INT(0, status);
    ASSERT_SYSCALL(status = run_to_file(slow1, head));
    ASSERT_FILE_EQ("out.txt", "y\n");
    ASSERT_EQ_INT(0, status);
}

static void test_reports_a_last_command_killed_by_a_signal(void) {
    char *cmd1[] = {"echo", "doomed", NULL};
    char *cmd2[] = {"sh", "-c", "kill -TERM $$", NULL};
    int status;
    ASSERT_SYSCALL(status = run_to_file(cmd1, cmd2));
    ASSERT_EQ_INT(128 + SIGTERM, status);
}

static void test_moves_300_kb_through_the_pipe(void) {
    size_t size = 300 * 1000, i, len = 0;
    char *data = malloc(size), *got;
    char *cmd1[] = {"cat", "big.txt", NULL};
    char *cmd2[] = {"cat", NULL};
    FILE *f;
    for (i = 0; i < size; ++i) {
        data[i] = (i % 64 == 63) ? '\n' : (char)('a' + (i * 7) % 26);
    }
    f = fopen("big.txt", "w");
    fwrite(data, 1, size, f);
    fclose(f);
    ASSERT_SYSCALL(run_to_file(cmd1, cmd2));
    got = ladder_read_file("out.txt", &len);
    ASSERT_NOT_NULL(got);
    ASSERT_EQ_INT(size, len);
    ASSERT_TRUE(memcmp(data, got, size) == 0);
    free(got);
    free(data);
}

static void test_finishes_when_the_second_command_stops_reading(void) {
    /* yes prints "y" lines forever. It stops only when it gets SIGPIPE, and
     * that happens only once no read end of the pipe is open anywhere,
     * including in your process. Both commands must run at the same time. */
    char *cmd1[] = {"yes", NULL};
    char *cmd2[] = {"head", "-n", "2", NULL};
    int status;
    ASSERT_SYSCALL(status = run_to_file(cmd1, cmd2));
    ASSERT_FILE_EQ("out.txt", "y\ny\n");
    ASSERT_EQ_INT(0, status);
}

static void test_a_missing_program_exits_with_127(void) {
    char *missing[] = {"no-such-program-codeladder", NULL};
    char *cat[] = {"cat", NULL};
    char *echo[] = {"echo", "lost", NULL};
    int status, err;
    /* Unflushed stdio output. A child that ends with exit() instead of
     * _exit() after a failed exec flushes it a second time. */
    FILE *pending = fopen("log.txt", "w");
    ASSERT_NOT_NULL(pending);
    fputs("written once\n", pending);
    errno = 0;
    status = run_to_file(echo, missing);
    err = errno;
    fclose(pending);
    ASSERT_SAVED_SYSCALL(status, err, "run_to_file(echo, missing)");
    ASSERT_EQ_INT(127, status);
    ASSERT_FILE_EQ("log.txt", "written once\n");
    /* A missing first command: cat just sees end of file. */
    ASSERT_SYSCALL(status = run_to_file(missing, cat));
    ASSERT_FILE_EQ("out.txt", "");
    ASSERT_EQ_INT(0, status);
}

/* A shell script that prints how many of its descriptors lead to the same
 * pipe as its descriptor FD (both ends of a pipe count). */
#define COUNT_PIPE_FDS(FD)                                                   \
    "out=$(readlink /proc/$$/fd/" FD "); n=0; "                              \
    "for f in /proc/$$/fd/*; do "                                            \
    "if [ \"$(readlink $f)\" = \"$out\" ]; then n=$((n + 1)); fi; "          \
    "done; echo $n"

static void test_each_command_holds_only_its_own_end(void) {
    char *count_out[] = {"sh", "-c", COUNT_PIPE_FDS("1"), NULL};
    char *count_in[] = {"sh", "-c", "cat >/dev/null; " COUNT_PIPE_FDS("0"), NULL};
    char *cat[] = {"cat", NULL};
    char *echo[] = {"echo", "hi", NULL};
    /* After dup2, each child must close both original pipe ends: cmd1
     * keeps only fd 1, cmd2 only fd 0. */
    ASSERT_SYSCALL(run_to_file(count_out, cat));
    ASSERT_FILE_EQ("out.txt", "1\n");
    ASSERT_SYSCALL(run_to_file(echo, count_in));
    ASSERT_FILE_EQ("out.txt", "1\n");
}

static void test_waits_for_both_commands_and_closes_the_pipe(void) {
    char *cmd1[] = {"echo", "tidy", NULL};
    char *cmd2[] = {"cat", NULL};
    int before = count_open_fds();
    ASSERT_SYSCALL(run_to_file(cmd1, cmd2));
    ASSERT_EQ_INT(before, count_open_fds());
    /* Both children were reaped. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

/* Run the pipeline with no free file descriptor left, so pipe() fails. */
static int run_without_free_fds(void) {
    char *cmd1[] = {"echo", "never", NULL};
    char *cmd2[] = {"cat", NULL};
    struct rlimit old, low;
    int lowest = dup(0), r, saved;
    close(lowest);
    getrlimit(RLIMIT_NOFILE, &old);
    low = old;
    low.rlim_cur = (rlim_t)lowest; /* every descriptor below this one is in use */
    setrlimit(RLIMIT_NOFILE, &low);
    errno = 0;
    r = run_pipeline(cmd1, cmd2);
    saved = errno;
    setrlimit(RLIMIT_NOFILE, &old);
    errno = saved;
    return r;
}

static void test_fails_with_emfile_when_no_descriptors_are_left(void) {
    ASSERT_ERRNO(run_without_free_fds(), EMFILE);
    /* No child was started. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_fails_with_eagain_when_fork_fails(void) {
    char *cmd1[] = {"echo", "never", NULL};
    char *cmd2[] = {"cat", NULL};
    struct rlimit old, limit;
    int before = count_open_fds(), r, err;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &old));
    limit = old;
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    errno = 0;
    r = run_pipeline(cmd1, cmd2);
    err = errno;
    setrlimit(RLIMIT_NPROC, &old);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EAGAIN, err);
    /* Both ends of the pipe were closed again. */
    ASSERT_EQ_INT(before, count_open_fds());
}

int main(void) {
    RUN_TEST(test_connects_the_output_of_one_command_to_the_next,
             "connects the output of the first command to the input of the second");
    RUN_TEST(test_the_second_command_sees_end_of_file,
             "the second command sees end of file when the first one is done");
    RUN_TEST(test_returns_the_status_of_the_last_command,
             "returns the exit code of the last command");
    RUN_TEST(test_ignores_the_status_of_the_first_command,
             "ignores the exit status of the first command");
    RUN_TEST(test_reports_a_last_command_killed_by_a_signal,
             "returns 128 + the signal number when the last command is killed");
    RUN_TEST(test_moves_300_kb_through_the_pipe, "moves 300 KB through the pipe");
    RUN_TEST(test_finishes_when_the_second_command_stops_reading,
             "finishes when the second command stops reading (yes | head -n 2)");
    RUN_TEST(test_a_missing_program_exits_with_127,
             "a program that cannot be run exits with status 127");
    RUN_TEST(test_each_command_holds_only_its_own_end,
             "each command holds only its own end of the pipe");
    RUN_TEST(test_waits_for_both_commands_and_closes_the_pipe,
             "waits for both commands and closes the pipe");
    RUN_TEST(test_fails_with_emfile_when_no_descriptors_are_left,
             "fails with EMFILE when no file descriptors are left");
    RUN_TEST(test_fails_with_eagain_when_fork_fails,
             "fails with EAGAIN when fork() fails, and closes both ends of the pipe");
    return ladder_done();
}
