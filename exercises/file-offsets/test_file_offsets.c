#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#include "file_offsets.h"

/* Most tests work on db, a fresh, empty record file open for reading and
 * writing. A test written as DB_TEST(name) { ... } gets db opened before its
 * body runs and closed afterwards, also when a failed assertion ends the
 * body early. */
static int db = -1;

static void with_db(void (*body)(void)) {
    db = open("records.db", O_RDWR | O_CREAT | O_TRUNC, 0644);
    ASSERT_SYSCALL(db);
    body();
    close(db);
}

#define DB_TEST(name)                       \
    static void name##_body(void);          \
    static void name(void) {                \
        with_db(name##_body);               \
    }                                       \
    static void name##_body(void)

/* A record holding text, padded with zero bytes. */
static void make_record(char *record, const char *text) {
    memset(record, 0, RECORD_SIZE);
    memcpy(record, text, strlen(text));
}

DB_TEST(test_writes_and_reads_back_a_record) {
    char in[RECORD_SIZE], out[RECORD_SIZE];
    make_record(in, "alice,31,engineer");
    ASSERT_SYSCALL(write_record(db, 0, in));
    memset(out, 'x', sizeof out);
    ASSERT_EQ_INT(1, read_record(db, 0, out));
    ASSERT_EQ_MEM(in, RECORD_SIZE, out, RECORD_SIZE);
}

DB_TEST(test_stores_records_side_by_side) {
    char a[RECORD_SIZE], b[RECORD_SIZE], c[RECORD_SIZE], expected[3 * RECORD_SIZE];
    size_t len = 0;
    char *data;
    make_record(a, "alice");
    make_record(b, "bob");
    make_record(c, "carol");
    ASSERT_SYSCALL(write_record(db, 0, a));
    ASSERT_SYSCALL(write_record(db, 2, c)); /* out of order on purpose */
    ASSERT_SYSCALL(write_record(db, 1, b));

    memcpy(expected, a, RECORD_SIZE);
    memcpy(expected + RECORD_SIZE, b, RECORD_SIZE);
    memcpy(expected + 2 * RECORD_SIZE, c, RECORD_SIZE);
    data = ladder_read_file("records.db", &len);
    ASSERT_NOT_NULL(data);
    ASSERT_EQ_MEM(expected, sizeof expected, data, len);
    free(data);
}

DB_TEST(test_overwrites_one_record_and_leaves_the_others_alone) {
    char rec[RECORD_SIZE], out[RECORD_SIZE], expected[RECORD_SIZE];
    int i;
    for (i = 0; i < 3; ++i) {
        memset(rec, 'a' + i, sizeof rec);
        ASSERT_SYSCALL(write_record(db, i, rec));
    }
    make_record(rec, "replaced");
    ASSERT_SYSCALL(write_record(db, 1, rec));

    ASSERT_EQ_INT(1, read_record(db, 0, out));
    memset(expected, 'a', sizeof expected);
    ASSERT_EQ_MEM(expected, RECORD_SIZE, out, RECORD_SIZE);
    ASSERT_EQ_INT(1, read_record(db, 1, out));
    ASSERT_EQ_MEM(rec, RECORD_SIZE, out, RECORD_SIZE);
    ASSERT_EQ_INT(1, read_record(db, 2, out));
    memset(expected, 'c', sizeof expected);
    ASSERT_EQ_MEM(expected, RECORD_SIZE, out, RECORD_SIZE);
    ASSERT_EQ_INT(3, count_records(db));
}

DB_TEST(test_counts_records) {
    char rec[RECORD_SIZE];
    int i;
    ASSERT_EQ_INT(0, count_records(db));
    make_record(rec, "row");
    for (i = 0; i < 5; ++i) {
        ASSERT_SYSCALL(write_record(db, i, rec));
    }
    ASSERT_EQ_INT(5, count_records(db));
}

DB_TEST(test_a_partial_record_at_the_end_does_not_count) {
    char text[70], out[RECORD_SIZE];
    memset(text, 'z', sizeof text); /* two whole records and 6 bytes of a third */
    ASSERT_EQ_INT(70, write(db, text, sizeof text));
    ASSERT_EQ_INT(2, count_records(db));
    ASSERT_EQ_INT(1, read_record(db, 1, out));
    ASSERT_EQ_INT(0, read_record(db, 2, out));
}

DB_TEST(test_reading_past_the_end_returns_0) {
    char rec[RECORD_SIZE], out[RECORD_SIZE];
    ASSERT_EQ_INT(0, read_record(db, 0, out));
    make_record(rec, "only one");
    ASSERT_SYSCALL(write_record(db, 0, rec));
    ASSERT_EQ_INT(0, read_record(db, 1, out));
    ASSERT_EQ_INT(0, read_record(db, 100, out));
    /* Record 100 million starts 3.2 GB into the file: more than an int can
     * hold, which is why offsets are off_t. */
    ASSERT_EQ_INT(0, read_record(db, 100000000, out));
}

DB_TEST(test_writing_past_the_end_leaves_a_hole_of_zeros) {
    char rec[RECORD_SIZE], out[RECORD_SIZE], zeros[RECORD_SIZE];
    make_record(rec, "far away");
    ASSERT_SYSCALL(write_record(db, 9, rec));
    ASSERT_EQ_INT(10, count_records(db));
    ASSERT_EQ_INT(10 * RECORD_SIZE, lseek(db, 0, SEEK_END));

    memset(zeros, 0, sizeof zeros);
    memset(out, 'x', sizeof out);
    ASSERT_EQ_INT(1, read_record(db, 4, out));
    ASSERT_EQ_MEM(zeros, RECORD_SIZE, out, RECORD_SIZE);
    ASSERT_EQ_INT(1, read_record(db, 9, out));
    ASSERT_EQ_MEM(rec, RECORD_SIZE, out, RECORD_SIZE);
}

DB_TEST(test_count_records_leaves_the_file_offset_alone) {
    char rec[RECORD_SIZE];
    make_record(rec, "row");
    ASSERT_SYSCALL(write_record(db, 0, rec));
    ASSERT_SYSCALL(write_record(db, 1, rec));
    ASSERT_EQ_INT(5, lseek(db, 5, SEEK_SET));
    ASSERT_EQ_INT(2, count_records(db));
    ASSERT_EQ_INT(5, lseek(db, 0, SEEK_CUR));
}

DB_TEST(test_read_and_write_leave_the_file_offset_alone) {
    char rec[RECORD_SIZE], out[RECORD_SIZE];
    ASSERT_EQ_INT(3, write(db, "abc", 3)); /* the file offset is now 3 */
    make_record(rec, "record");
    ASSERT_SYSCALL(write_record(db, 1, rec));
    ASSERT_EQ_INT(3, lseek(db, 0, SEEK_CUR));
    ASSERT_EQ_INT(1, read_record(db, 1, out));
    ASSERT_EQ_INT(3, lseek(db, 0, SEEK_CUR));
    ASSERT_EQ_INT(3, write(db, "def", 3)); /* continues right after "abc" */
    ASSERT_EQ_INT(1, read_record(db, 0, out));
    ASSERT_EQ_MEM("abcdef", 6, out, 6);
}

/* Each helper calls one function on a fresh pipe, closes the pipe, and
 * returns the function's result with its errno. */
static long long write_record_on_a_pipe(void) {
    char rec[RECORD_SIZE];
    int fds[2], saved;
    long long result;
    if (pipe(fds) == -1) {
        return -2;
    }
    make_record(rec, "nope");
    errno = 0;
    result = write_record(fds[1], 0, rec);
    saved = errno;
    close(fds[0]);
    close(fds[1]);
    errno = saved;
    return result;
}

static long long read_record_on_a_pipe(void) {
    char rec[RECORD_SIZE];
    int fds[2], saved;
    long long result;
    if (pipe(fds) == -1) {
        return -2;
    }
    errno = 0;
    result = read_record(fds[0], 0, rec);
    saved = errno;
    close(fds[0]);
    close(fds[1]);
    errno = saved;
    return result;
}

static long long count_records_on_a_pipe(void) {
    int fds[2], saved;
    long long result;
    if (pipe(fds) == -1) {
        return -2;
    }
    errno = 0;
    result = count_records(fds[0]);
    saved = errno;
    close(fds[0]);
    close(fds[1]);
    errno = saved;
    return result;
}

static void test_fails_with_espipe_on_a_pipe(void) {
    ASSERT_ERRNO(write_record_on_a_pipe(), ESPIPE);
    ASSERT_ERRNO(read_record_on_a_pipe(), ESPIPE);
    ASSERT_ERRNO(count_records_on_a_pipe(), ESPIPE);
}

DB_TEST(test_fails_with_einval_for_a_negative_index) {
    char rec[RECORD_SIZE];
    make_record(rec, "nope");
    ASSERT_ERRNO(write_record(db, -1, rec), EINVAL);
    ASSERT_ERRNO(read_record(db, -1, rec), EINVAL);
    ASSERT_EQ_INT(0, count_records(db));
}

int main(void) {
    RUN_TEST(test_writes_and_reads_back_a_record, "writes a record and reads it back");
    RUN_TEST(test_stores_records_side_by_side,
             "stores record i at byte i * RECORD_SIZE, side by side");
    RUN_TEST(test_overwrites_one_record_and_leaves_the_others_alone,
             "overwrites one record and leaves the others alone");
    RUN_TEST(test_counts_records, "counts the records in a file");
    RUN_TEST(test_a_partial_record_at_the_end_does_not_count,
             "a partial record at the end is not counted or read");
    RUN_TEST(test_reading_past_the_end_returns_0, "reading past the end returns 0");
    RUN_TEST(test_writing_past_the_end_leaves_a_hole_of_zeros,
             "writing past the end leaves a hole that reads as zeros");
    RUN_TEST(test_count_records_leaves_the_file_offset_alone,
             "count_records leaves the file offset where it was");
    RUN_TEST(test_read_and_write_leave_the_file_offset_alone,
             "read_record and write_record leave the file offset where it was");
    RUN_TEST(test_fails_with_espipe_on_a_pipe, "all three fail with ESPIPE on a pipe");
    RUN_TEST(test_fails_with_einval_for_a_negative_index,
             "fails with EINVAL for a negative index");
    return ladder_done();
}
