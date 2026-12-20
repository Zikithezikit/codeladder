#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "append_log.h"

#define WRITERS 4
#define LINES_PER_WRITER 50

static void test_open_log_creates_a_missing_log_with_mode_0644(void) {
    struct stat st;
    int fd;
    umask(0); /* no bits removed: the file gets exactly the mode open was given */
    fd = open_log("app.log");
    ASSERT_SYSCALL(fd);
    ASSERT_SYSCALL(close(fd));
    ASSERT_SYSCALL(stat("app.log", &st));
    ASSERT_EQ_OCT(0644, st.st_mode & 0777);
    ASSERT_FILE_EQ("app.log", "");
}

static void test_open_log_opens_for_writing_in_append_mode(void) {
    int fd = open_log("app.log"), flags;
    ASSERT_SYSCALL(fd);
    flags = fcntl(fd, F_GETFL); /* the flags the descriptor was opened with */
    close(fd);
    ASSERT_SYSCALL(flags);
    ASSERT_TRUE((flags & O_APPEND) != 0);
    ASSERT_TRUE((flags & O_ACCMODE) == O_WRONLY || (flags & O_ACCMODE) == O_RDWR);
}

/* Open path with open_log, log one line, close it again. Returns
 * log_line's result (or open_log's, if that failed) with its errno. */
static int log_to(const char *path, const char *line) {
    int fd = open_log(path), result, saved;
    if (fd == -1) {
        return -1;
    }
    errno = 0;
    result = log_line(fd, line);
    saved = errno;
    close(fd);
    errno = saved;
    return result;
}

static void test_appends_lines_with_a_newline(void) {
    ASSERT_SYSCALL(log_to("app.log", "server started"));
    ASSERT_SYSCALL(log_to("app.log", "listening on port 8080"));
    ASSERT_FILE_EQ("app.log", "server started\nlistening on port 8080\n");
}

static void test_keeps_what_was_already_in_the_log(void) {
    ladder_write_file("app.log", "yesterday's entry\n");
    ASSERT_SYSCALL(log_to("app.log", "today's entry"));
    ASSERT_FILE_EQ("app.log", "yesterday's entry\ntoday's entry\n");
}

static void test_logs_an_empty_line_and_a_long_line(void) {
    static char line[10001], expected[10020];
    memset(line, 'x', sizeof line - 1);
    line[sizeof line - 1] = '\0';
    snprintf(expected, sizeof expected, "before\n\n%s\nafter\n", line);
    ASSERT_SYSCALL(log_to("app.log", "before"));
    ASSERT_SYSCALL(log_to("app.log", ""));
    ASSERT_SYSCALL(log_to("app.log", line));
    ASSERT_SYSCALL(log_to("app.log", "after"));
    ASSERT_FILE_EQ("app.log", expected);
}

/* A datagram socket keeps the data of every write() call as a separate
 * message, unlike a file or a pipe, which just add bytes to a stream. So
 * the messages that arrive show how many write() calls log_line made. */
static void test_writes_each_line_with_a_single_write(void) {
    static char line[5001], expected[5002], received[8192];
    size_t len = 0;
    int sv[2], logged, write_calls = 0;
    memset(line, 'y', sizeof line - 1); /* long, so stdio buffers would split it */
    line[sizeof line - 1] = '\0';
    snprintf(expected, sizeof expected, "%s\n", line);
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_DGRAM, 0, sv));
    logged = log_line(sv[0], line);
    for (;;) {
        ssize_t n = recv(sv[1], received + len, sizeof received - len, MSG_DONTWAIT);
        if (n <= 0) {
            break; /* EAGAIN: no more messages */
        }
        write_calls++;
        len += (size_t)n;
    }
    close(sv[0]);
    close(sv[1]);
    ASSERT_EQ_INT(0, logged);
    ASSERT_EQ_INT(1, write_calls);
    ASSERT_EQ_MEM(expected, strlen(expected), received, len);
}

static void test_two_descriptors_never_overwrite_each_other(void) {
    int a = open_log("app.log");
    int b = open_log("app.log");
    int all_calls_succeeded = a != -1 && b != -1 &&
                              log_line(a, "one") == 0 && log_line(b, "two") == 0 &&
                              log_line(a, "three") == 0 && log_line(b, "four") == 0;
    if (a != -1) {
        close(a);
    }
    if (b != -1) {
        close(b);
    }
    ASSERT_TRUE(all_calls_succeeded);
    ASSERT_FILE_EQ("app.log", "one\ntwo\nthree\nfour\n");
}

/* Check that every line looks like "writer W line L", that each writer's
 * lines are all there, and that they are in order. */
static int check_concurrent_log(const char *data) {
    int next[WRITERS] = {0};
    int total = 0;
    const char *p = data;
    while (*p != '\0') {
        const char *end = strchr(p, '\n');
        int w, l, used = 0;
        if (end == NULL) {
            return 0; /* a line without its newline */
        }
        if (sscanf(p, "writer %d line %d%n", &w, &l, &used) != 2 || p + used != end) {
            return 0; /* a mangled line */
        }
        if (w < 0 || w >= WRITERS || l != next[w]) {
            return 0; /* lost, repeated or reordered */
        }
        next[w]++;
        total++;
        p = end + 1;
    }
    return total == WRITERS * LINES_PER_WRITER;
}

static void test_several_processes_appending_at_once_lose_no_lines(void) {
    pid_t pids[WRITERS];
    int w, failures = 0, status;
    char *data;

    for (w = 0; w < WRITERS; ++w) {
        pids[w] = fork();
        if (pids[w] == 0) {
            char line[64];
            int l, fd = open_log("shared.log");
            if (fd == -1) {
                _exit(1);
            }
            for (l = 0; l < LINES_PER_WRITER; ++l) {
                snprintf(line, sizeof line, "writer %d line %d", w, l);
                if (log_line(fd, line) == -1) {
                    _exit(1);
                }
            }
            close(fd);
            _exit(0);
        }
    }
    for (w = 0; w < WRITERS; ++w) {
        if (pids[w] == -1 || waitpid(pids[w], &status, 0) == -1 || !WIFEXITED(status) ||
            WEXITSTATUS(status) != 0) {
            failures++;
        }
    }
    ASSERT_EQ_INT(0, failures);

    data = ladder_read_file("shared.log", NULL);
    ASSERT_NOT_NULL(data);
    ASSERT_TRUE(check_concurrent_log(data));
    free(data);
}

static void test_rejects_a_line_containing_a_newline(void) {
    ladder_write_file("app.log", "");
    ASSERT_ERRNO(log_to("app.log", "two\nlines"), EINVAL);
    ASSERT_FILE_EQ("app.log", "");
}

static void test_log_line_leaves_the_descriptor_open(void) {
    int fd = open_log("app.log"), logged, still_open;
    ASSERT_SYSCALL(fd);
    logged = log_line(fd, "hello");
    still_open = fcntl(fd, F_GETFD) != -1; /* fails with EBADF if fd was closed */
    if (still_open) {
        close(fd);
    }
    ASSERT_EQ_INT(0, logged);
    ASSERT_TRUE(still_open);
}

static void test_open_log_fails_with_enoent_when_the_directory_is_missing(void) {
    ASSERT_ERRNO(open_log("no/such/dir/app.log"), ENOENT);
}

/* log_line on a descriptor of path opened with O_RDONLY. */
static int log_to_read_only(const char *path, const char *line) {
    int fd = open(path, O_RDONLY), result, saved;
    if (fd == -1) {
        return -2;
    }
    errno = 0;
    result = log_line(fd, line);
    saved = errno;
    close(fd);
    errno = saved;
    return result;
}

static void test_log_line_fails_with_ebadf_on_a_read_only_descriptor(void) {
    ladder_write_file("app.log", "existing\n");
    ASSERT_ERRNO(log_to_read_only("app.log", "hello"), EBADF);
    ASSERT_FILE_EQ("app.log", "existing\n");
}

int main(void) {
    RUN_TEST(test_open_log_creates_a_missing_log_with_mode_0644,
             "open_log creates a missing log, empty, with mode 0644");
    RUN_TEST(test_open_log_opens_for_writing_in_append_mode,
             "open_log opens the file for writing with O_APPEND");
    RUN_TEST(test_appends_lines_with_a_newline, "log_line appends each line with a newline");
    RUN_TEST(test_keeps_what_was_already_in_the_log, "keeps what was already in the log");
    RUN_TEST(test_logs_an_empty_line_and_a_long_line,
             "logs an empty line and a 10000-character line exactly");
    RUN_TEST(test_writes_each_line_with_a_single_write,
             "writes a 5000-character line and its newline with a single write() call");
    RUN_TEST(test_two_descriptors_never_overwrite_each_other,
             "two descriptors on the same log never overwrite each other");
    RUN_TEST(test_several_processes_appending_at_once_lose_no_lines,
             "4 processes appending 50 lines each at once lose no lines");
    RUN_TEST(test_rejects_a_line_containing_a_newline,
             "rejects a line containing a newline with EINVAL, writing nothing");
    RUN_TEST(test_log_line_leaves_the_descriptor_open, "log_line leaves the descriptor open");
    RUN_TEST(test_open_log_fails_with_enoent_when_the_directory_is_missing,
             "open_log fails with ENOENT when the directory is missing");
    RUN_TEST(test_log_line_fails_with_ebadf_on_a_read_only_descriptor,
             "log_line fails with EBADF on a descriptor opened read-only");
    return ladder_done();
}
