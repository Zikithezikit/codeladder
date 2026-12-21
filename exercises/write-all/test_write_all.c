#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/time.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "write_all.h"

#define BIG (256 * 1024)

static unsigned char pattern(size_t i) {
    return (unsigned char)(i % 251);
}

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = 0;
    pause.tv_nsec = ms * 1000 * 1000;
    nanosleep(&pause, NULL);
}

/* An interval timer sends SIGALRM every 10 ms. The handler is installed
 * without SA_RESTART, so a blocked read() or write() is interrupted: it
 * returns a short count, or fails with EINTR if nothing was transferred. */
static void on_alarm(int sig) {
    (void)sig;
}

static int start_ticking(void) {
    struct sigaction sa;
    struct itimerval every_10ms;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_alarm;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* no SA_RESTART */
    if (sigaction(SIGALRM, &sa, NULL) == -1) {
        return -1;
    }
    memset(&every_10ms, 0, sizeof every_10ms);
    every_10ms.it_interval.tv_usec = 10 * 1000;
    every_10ms.it_value.tv_usec = 10 * 1000;
    return setitimer(ITIMER_REAL, &every_10ms, NULL);
}

static void stop_ticking(void) {
    struct itimerval off;
    memset(&off, 0, sizeof off);
    setitimer(ITIMER_REAL, &off, NULL);
}

/* Run in a child: read everything from fd and check it is BIG bytes of the
 * pattern. Starts late, so the writer finds the pipe full and blocks. Reads
 * on to end of file even after a wrong byte, so a writer that sends wrong
 * data finishes and the test fails on reader_got_every_byte. Stops after
 * more than BIG bytes, so a writer that never stops fails with EPIPE
 * instead of hanging. */
static int receive_big(int fd) {
    unsigned char buf[4096];
    size_t total = 0;
    ssize_t n, i;
    int ok = 1;
    sleep_ms(100);
    while ((n = read(fd, buf, sizeof buf)) != 0) {
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return 1;
        }
        for (i = 0; i < n; ++i) {
            if (buf[i] != pattern(total + (size_t)i)) {
                ok = 0;
            }
        }
        total += (size_t)n;
        if (total > BIG) {
            return 1;
        }
    }
    return ok && total == BIG ? 0 : 1;
}

/* Create path, write_all the data to it, close it; returns write_all's
 * result with its errno. */
static int write_all_to_new_file(const char *path, const void *data, size_t len) {
    int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644), result, saved;
    if (fd == -1) {
        return -2;
    }
    errno = 0;
    result = write_all(fd, data, len);
    saved = errno;
    close(fd);
    errno = saved;
    return result;
}

static void test_write_all_writes_a_buffer_to_a_file(void) {
    const char *text = "the quick brown fox jumps over the lazy dog\n";
    int result;
    ASSERT_SYSCALL(result = write_all_to_new_file("out.txt", text, strlen(text)));
    ASSERT_EQ_INT(0, result);
    ASSERT_FILE_EQ("out.txt", text);
}

static void test_write_all_of_zero_bytes_writes_nothing(void) {
    ASSERT_SYSCALL(write_all_to_new_file("out.txt", "ignored", 0));
    ASSERT_FILE_EQ("out.txt", "");
}

/* write_all len bytes into a pipe while SIGALRM ticks. A child process
 * reads them slowly and checks them; *reader_got_every_byte tells whether
 * it got exactly BIG bytes of the pattern, in order. Returns write_all's
 * result with its errno. */
static int write_all_to_a_slow_reader(const void *data, size_t len,
                                      int *reader_got_every_byte) {
    int fds[2], status = 0, result, saved;
    pid_t pid;
    *reader_got_every_byte = 0;
    if (pipe(fds) == -1) {
        return -2;
    }
    pid = fork();
    if (pid == -1) {
        close(fds[0]);
        close(fds[1]);
        return -2;
    }
    if (pid == 0) {
        close(fds[1]);
        _exit(receive_big(fds[0]));
    }
    close(fds[0]);

    start_ticking();
    errno = 0;
    result = write_all(fds[1], data, len);
    saved = errno;
    stop_ticking();
    close(fds[1]); /* the reader sees end of file */
    waitpid(pid, &status, 0);
    *reader_got_every_byte = WIFEXITED(status) && WEXITSTATUS(status) == 0;
    errno = saved;
    return result;
}

static void test_write_all_finishes_a_pipe_write_interrupted_by_signals(void) {
    static unsigned char data[BIG];
    int reader_got_every_byte = 0;
    size_t i;
    for (i = 0; i < BIG; ++i) {
        data[i] = pattern(i);
    }
    signal(SIGPIPE, SIG_IGN); /* if the reader gives up, fail with EPIPE */
    ASSERT_SYSCALL(write_all_to_a_slow_reader(data, BIG, &reader_got_every_byte));
    ASSERT_TRUE(reader_got_every_byte); /* the reader got every byte, in order */
}

static void test_write_all_reports_the_error_after_a_short_write(void) {
    struct rlimit limit;
    struct stat st;
    char data[3000];
    memset(data, 'x', sizeof data);
    signal(SIGXFSZ, SIG_IGN); /* fail with EFBIG instead of being killed */
    ASSERT_SYSCALL(getrlimit(RLIMIT_FSIZE, &limit));
    limit.rlim_cur = 1000; /* files may grow to 1000 bytes */
    ASSERT_SYSCALL(setrlimit(RLIMIT_FSIZE, &limit));

    /* The first write() writes 1000 bytes; the next one fails with EFBIG. */
    ASSERT_ERRNO(write_all_to_new_file("out.txt", data, sizeof data), EFBIG);
    ASSERT_SYSCALL(stat("out.txt", &st));
    ASSERT_EQ_INT(1000, st.st_size);
}

/* write_all to a pipe whose read end is already closed. */
static int write_all_to_an_unread_pipe(const void *data, size_t len) {
    int fds[2], result, saved;
    if (pipe(fds) == -1) {
        return -2;
    }
    close(fds[0]);
    errno = 0;
    result = write_all(fds[1], data, len);
    saved = errno;
    close(fds[1]);
    errno = saved;
    return result;
}

static void test_write_all_fails_with_epipe_when_nobody_reads(void) {
    signal(SIGPIPE, SIG_IGN); /* fail with EPIPE instead of being killed */
    ASSERT_ERRNO(write_all_to_an_unread_pipe("hello", 5), EPIPE);
}

static void test_read_exactly_reads_count_bytes_at_a_time(void) {
    char first[8], second[8], third[1];
    ssize_t got_first, got_second, got_none;
    int fd;
    ladder_write_file("in.txt", "0123456789abcdefghij");
    ASSERT_SYSCALL(fd = open("in.txt", O_RDONLY));
    got_first = read_exactly(fd, first, 8);
    got_second = read_exactly(fd, second, 8);
    got_none = read_exactly(fd, third, 0);
    close(fd);
    ASSERT_EQ_INT(8, got_first);
    ASSERT_EQ_MEM("01234567", 8, first, 8);
    ASSERT_EQ_INT(8, got_second);
    ASSERT_EQ_MEM("89abcdef", 8, second, 8);
    ASSERT_EQ_INT(0, got_none);
}

static void test_read_exactly_collects_data_that_arrives_in_pieces(void) {
    char expected[150], buf[150];
    int fds[2], status = 0, i;
    ssize_t first, second;
    pid_t pid;
    for (i = 0; i < 150; ++i) {
        expected[i] = (char)('A' + i % 26);
    }
    ASSERT_SYSCALL(pipe(fds));
    ASSERT_SYSCALL(pid = fork());
    if (pid == 0) {
        /* The writer: 10 pieces of 15 bytes, with pauses in between. When
         * the 7th piece arrives, the first call still needs only 10 of its
         * 15 bytes. */
        close(fds[0]);
        for (i = 0; i < 10; ++i) {
            if (write(fds[1], expected + 15 * i, 15) != 15) {
                _exit(1);
            }
            sleep_ms(5);
        }
        _exit(0);
    }
    close(fds[1]);
    memset(buf, 0, sizeof buf);
    first = read_exactly(fds[0], buf, 100);
    second = read_exactly(fds[0], buf + 100, 50); /* what the first call left */
    close(fds[0]);
    waitpid(pid, &status, 0);

    ASSERT_EQ_INT(100, first);
    ASSERT_EQ_INT(50, second);
    ASSERT_EQ_MEM(expected, 150, buf, 150);
}

/* read_exactly count bytes from a pipe while SIGALRM ticks. A child process
 * writes "worth the wait" after 100 ms, long enough for several SIGALRMs to
 * interrupt read(). Returns read_exactly's result with its errno. */
static ssize_t read_exactly_from_a_late_writer(char *buf, size_t count) {
    int fds[2], status = 0, saved;
    ssize_t result;
    pid_t pid;
    if (pipe(fds) == -1) {
        return -2;
    }
    pid = fork();
    if (pid == -1) {
        close(fds[0]);
        close(fds[1]);
        return -2;
    }
    if (pid == 0) {
        close(fds[0]);
        sleep_ms(100);
        _exit(write(fds[1], "worth the wait", 14) != 14);
    }
    close(fds[1]);

    start_ticking();
    errno = 0;
    result = read_exactly(fds[0], buf, count);
    saved = errno;
    stop_ticking();
    close(fds[0]);
    waitpid(pid, &status, 0);
    errno = saved;
    return result;
}

static void test_read_exactly_retries_after_eintr(void) {
    char buf[64];
    ssize_t got;
    ASSERT_SYSCALL(got = read_exactly_from_a_late_writer(buf, 14));
    ASSERT_EQ_INT(14, got);
    ASSERT_EQ_MEM("worth the wait", 14, buf, 14);
}

static void test_read_exactly_returns_a_short_count_at_end_of_file(void) {
    char buf[32], more[32];
    ssize_t got, got_more;
    int fd;
    ladder_write_file("in.txt", "short");
    ASSERT_SYSCALL(fd = open("in.txt", O_RDONLY));
    got = read_exactly(fd, buf, sizeof buf);
    got_more = read_exactly(fd, more, sizeof more);
    close(fd);
    ASSERT_EQ_INT(5, got);
    ASSERT_EQ_MEM("short", 5, buf, 5);
    ASSERT_EQ_INT(0, got_more);
}

static void test_both_fail_with_ebadf_on_a_closed_descriptor(void) {
    char buf[8];
    int fd;
    ASSERT_SYSCALL(fd = open("/dev/null", O_RDONLY));
    ASSERT_SYSCALL(close(fd));
    ASSERT_ERRNO(write_all(fd, "data", 4), EBADF);
    ASSERT_ERRNO(read_exactly(fd, buf, sizeof buf), EBADF);
}

int main(void) {
    RUN_TEST(test_write_all_writes_a_buffer_to_a_file, "write_all writes a buffer to a file");
    RUN_TEST(test_write_all_of_zero_bytes_writes_nothing,
             "write_all of 0 bytes succeeds and writes nothing");
    RUN_TEST(test_write_all_finishes_a_pipe_write_interrupted_by_signals,
             "write_all finishes a 256 KiB pipe write interrupted by signals");
    RUN_TEST(test_write_all_reports_the_error_after_a_short_write,
             "write_all continues after a short write and reports EFBIG at the size limit");
    RUN_TEST(test_write_all_fails_with_epipe_when_nobody_reads,
             "write_all fails with EPIPE when nobody reads the pipe");
    RUN_TEST(test_read_exactly_reads_count_bytes_at_a_time,
             "read_exactly reads exactly count bytes at a time");
    RUN_TEST(test_read_exactly_collects_data_that_arrives_in_pieces,
             "read_exactly collects pipe data that arrives in pieces, and no more");
    RUN_TEST(test_read_exactly_retries_after_eintr,
             "read_exactly retries when a signal interrupts read()");
    RUN_TEST(test_read_exactly_returns_a_short_count_at_end_of_file,
             "read_exactly returns a short count at end of file, then 0");
    RUN_TEST(test_both_fail_with_ebadf_on_a_closed_descriptor,
             "both fail with EBADF on a closed descriptor");
    return ladder_done();
}
