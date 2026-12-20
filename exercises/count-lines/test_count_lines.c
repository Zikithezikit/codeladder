#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "count_lines.h"


/* Checks a result saved earlier, so the test could clean up before
 * asserting. ASSERT_SYSCALL sets errno to 0 before it evaluates its argument,
 * so it would report errno 0 for a saved result; this reports the errno saved
 * right after the call, under the call's own text. */
#define ASSERT_SAVED_SYSCALL(result, saved_errno, call_text)                \
    do {                                                                     \
        if ((long long)(result) == -1) {                                     \
            ladder_report_syscall(__LINE__, (call_text), (saved_errno));     \
            return;                                                          \
        }                                                                    \
    } while (0)

#define ASSERT_COUNTS(c, expected_lines, expected_words, expected_bytes) \
    do {                                                                 \
        ASSERT_EQ_INT((expected_lines), c.lines);                        \
        ASSERT_EQ_INT((expected_words), c.words);                        \
        ASSERT_EQ_INT((expected_bytes), c.bytes);                        \
    } while (0)

/* Counts filled with garbage, so a solution must set every field. */
static struct counts garbage(void) {
    struct counts c;
    c.lines = c.words = c.bytes = 777;
    return c;
}

/* The descriptor number the next open() would get: the lowest free one. */
static int lowest_free_fd(void) {
    int fd = open("/dev/null", O_RDONLY);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

static void test_counts_a_small_file(void) {
    struct counts c = garbage();
    ladder_write_file("poem.txt", "hello world\nsecond line here\n");
    ASSERT_SYSCALL(count_file("poem.txt", &c));
    ASSERT_COUNTS(c, 2, 5, 29);
}

static void test_counts_an_empty_file(void) {
    struct counts c = garbage();
    ladder_write_file("empty.txt", "");
    ASSERT_SYSCALL(count_file("empty.txt", &c));
    ASSERT_COUNTS(c, 0, 0, 0);
}

static void test_counts_a_last_line_without_a_newline(void) {
    struct counts c = garbage();
    ladder_write_file("notes.txt", "one\ntwo\nthree");
    ASSERT_SYSCALL(count_file("notes.txt", &c));
    ASSERT_COUNTS(c, 3, 3, 13);
}

static void test_handles_blank_lines_and_runs_of_white_space(void) {
    struct counts c = garbage();
    ladder_write_file("spaces.txt", "\n\n   two \t\t words   \r\n\n\v\f");
    ASSERT_SYSCALL(count_file("spaces.txt", &c));
    ASSERT_COUNTS(c, 5, 2, 25);
}

static void test_counts_words_with_non_ascii_letters(void) {
    struct counts c = garbage();
    /* UTF-8 encodes letters like these as bytes from 0x80 to 0xff, which
     * are negative in a plain (signed) char. None of them is white space. */
    ladder_write_file("words.txt", "na\xc3\xaf" "ve caf\xc3\xa9\n" "\xc3\xbc" "ber stra\xc3\x9f" "e\n");
    ASSERT_SYSCALL(count_file("words.txt", &c));
    ASSERT_COUNTS(c, 2, 4, 27);
}

static void test_counts_words_and_lines_across_buffer_boundaries(void) {
    struct counts c = garbage();
    FILE *f = fopen("big.txt", "w");
    int i;
    ASSERT_NOT_NULL(f);
    /* 12-byte lines: no power-of-two buffer size divides the file evenly,
     * so reads end in the middle of words and lines. */
    for (i = 0; i < 20000; ++i) {
        fputs("abcdefg hij\n", f);
    }
    fputs("tail", f);
    fclose(f);

    ASSERT_SYSCALL(count_file("big.txt", &c));
    ASSERT_COUNTS(c, 20001, 40001, 240004);
}

static void test_counts_data_that_arrives_in_pieces(void) {
    static const char *pieces[] = {"hel", "lo wor", "ld\nlast li", "ne\n"};
    struct counts c = garbage();
    int fds[2], status = 0, result, err;
    pid_t pid;

    ASSERT_SYSCALL(pipe(fds));
    ASSERT_SYSCALL(pid = fork());
    if (pid == 0) {
        /* The writer: words and lines are split across separate writes. */
        struct timespec pause = {0, 20 * 1000 * 1000};
        size_t i;
        close(fds[0]);
        for (i = 0; i < 4; ++i) {
            if (write(fds[1], pieces[i], strlen(pieces[i])) == -1) {
                _exit(1);
            }
            nanosleep(&pause, NULL);
        }
        _exit(0);
    }
    close(fds[1]);
    errno = 0;
    result = count_fd(fds[0], &c);
    err = errno;
    close(fds[0]);
    waitpid(pid, &status, 0);

    ASSERT_SAVED_SYSCALL(result, err, "count_fd(fds[0], &c)");
    ASSERT_COUNTS(c, 2, 4, 22);
}

/* Open path, read and drop its first skip bytes, then count the rest with
 * count_fd. Closes the file and returns count_fd's result with its errno.
 * *still_open tells whether count_fd left the descriptor open. */
static int count_fd_after_skipping(const char *path, size_t skip, struct counts *c,
                                   int *still_open) {
    char buf[64];
    int fd = open(path, O_RDONLY), result, saved;
    if (fd == -1 || skip > sizeof buf || read(fd, buf, skip) != (ssize_t)skip) {
        return -2;
    }
    errno = 0;
    result = count_fd(fd, c);
    saved = errno;
    *still_open = fcntl(fd, F_GETFD) != -1; /* fails with EBADF if fd was closed */
    if (*still_open) {
        close(fd);
    }
    errno = saved;
    return result;
}

static void test_count_fd_starts_at_the_current_position_and_leaves_fd_open(void) {
    struct counts c = garbage();
    int still_open = 0;
    ladder_write_file("list.txt", "first\nsecond\nthird\n");
    /* skip "first\n" */
    ASSERT_SYSCALL(count_fd_after_skipping("list.txt", 6, &c, &still_open));
    ASSERT_TRUE(still_open);
    ASSERT_COUNTS(c, 2, 2, 13);
}

static void test_count_file_closes_its_descriptor(void) {
    struct counts c = garbage();
    int before = lowest_free_fd(), i;
    ladder_write_file("poem.txt", "hello\n");
    for (i = 0; i < 3; ++i) {
        ASSERT_SYSCALL(count_file("poem.txt", &c));
    }
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_count_fd_fails_with_ebadf_on_a_closed_descriptor(void) {
    struct counts c = garbage();
    int fd;
    ASSERT_SYSCALL(fd = open("/dev/null", O_RDONLY));
    ASSERT_SYSCALL(close(fd));
    ASSERT_ERRNO(count_fd(fd, &c), EBADF);
}

static void test_count_file_fails_with_enoent_when_the_file_is_missing(void) {
    struct counts c = garbage();
    ASSERT_ERRNO(count_file("missing.txt", &c), ENOENT);
}

static void test_count_file_fails_with_eisdir_and_closes_the_directory(void) {
    struct counts c = garbage();
    int before = lowest_free_fd();
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_ERRNO(count_file("folder", &c), EISDIR);
    ASSERT_EQ_INT(before, lowest_free_fd());
}

int main(void) {
    RUN_TEST(test_counts_a_small_file, "counts the lines, words and bytes of a small file");
    RUN_TEST(test_counts_an_empty_file, "counts an empty file as 0 lines, 0 words, 0 bytes");
    RUN_TEST(test_counts_a_last_line_without_a_newline,
             "counts a last line that has no newline");
    RUN_TEST(test_handles_blank_lines_and_runs_of_white_space,
             "handles blank lines and runs of white space");
    RUN_TEST(test_counts_words_with_non_ascii_letters,
             "counts words with non-ASCII (UTF-8) letters as single words");
    RUN_TEST(test_counts_words_and_lines_across_buffer_boundaries,
             "counts a 240 KB file whose words cross buffer boundaries");
    RUN_TEST(test_counts_data_that_arrives_in_pieces,
             "counts pipe data whose words arrive split across reads");
    RUN_TEST(test_count_fd_starts_at_the_current_position_and_leaves_fd_open,
             "count_fd counts from the descriptor's current position and leaves it open");
    RUN_TEST(test_count_file_closes_its_descriptor, "count_file closes the descriptor it opened");
    RUN_TEST(test_count_fd_fails_with_ebadf_on_a_closed_descriptor,
             "count_fd fails with EBADF on a closed descriptor");
    RUN_TEST(test_count_file_fails_with_enoent_when_the_file_is_missing,
             "count_file fails with ENOENT when the file is missing");
    RUN_TEST(test_count_file_fails_with_eisdir_and_closes_the_directory,
             "count_file fails with EISDIR for a directory and closes it");
    return ladder_done();
}
