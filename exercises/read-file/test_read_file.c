#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "read_file.h"

/* The descriptor number the next open() would get: the lowest free one.
 * If read_file leaves a descriptor open, this number goes up. */
static int lowest_free_fd(void) {
    int fd = open("/dev/null", O_RDONLY);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

/* Fill blocks of many sizes with '#' and free every other one, so the
 * next buffers malloc hands out are likely to hold junk rather than zeros.
 * A solution that forgets the final '\0' then fails visibly. The other
 * blocks stay allocated (in kept) until clean_the_heap, so the allocator
 * keeps the freed ones around for reuse instead of returning them to the
 * kernel, which would hand out fresh zeroed memory. */
#define KEPT_MAX 1024
static char *kept[KEPT_MAX];
static int nkept = 0;

static void dirty_the_heap(void) {
    size_t size;
    for (size = 16; size <= 20 * 1024; size += size / 8) {
        char *blocks[16];
        int i;
        for (i = 0; i < 16; ++i) {
            blocks[i] = malloc(size);
            if (blocks[i] != NULL) {
                memset(blocks[i], '#', size);
            }
        }
        for (i = 0; i < 16; ++i) {
            if (i % 2 == 0 && nkept < KEPT_MAX) {
                kept[nkept++] = blocks[i];
            } else {
                free(blocks[i]);
            }
        }
    }
}

static void clean_the_heap(void) {
    while (nkept > 0) {
        free(kept[--nkept]);
    }
}

/* read_file as a system-call-style result: -1 if it returned NULL, else 0. */
static int try_read_file(const char *path) {
    size_t len = 0;
    char *data = read_file(path, &len);
    if (data == NULL) {
        return -1;
    }
    free(data);
    return 0;
}

static void test_reads_a_small_text_file(void) {
    size_t len = 999;
    char *data;
    ladder_write_file("hello.txt", "hello, world\nthis is the second line of a small text file\n");
    dirty_the_heap();
    data = read_file("hello.txt", &len);
    clean_the_heap();
    ASSERT_NOT_NULL(data);
    ASSERT_EQ_STR("hello, world\nthis is the second line of a small text file\n", data);
    ASSERT_EQ_INT(58, len);
    free(data);
}

static void test_reads_an_empty_file(void) {
    size_t len = 999;
    char *data;
    ladder_write_file("empty.txt", "");
    dirty_the_heap();
    data = read_file("empty.txt", &len);
    clean_the_heap();
    ASSERT_NOT_NULL(data);
    ASSERT_EQ_STR("", data);
    ASSERT_EQ_INT(0, len);
    free(data);
}

static void test_reads_a_file_larger_than_any_fixed_buffer(void) {
    /* Exactly 1 MiB: a buffer that doubles in size ends up exactly full, so
     * there must still be room for the final '\0'. */
    size_t size = 1024 * 1024, i, len = 0;
    char *expected = malloc(size + 1);
    char *data;
    FILE *f;
    ASSERT_NOT_NULL(expected);
    for (i = 0; i < size; ++i) {
        expected[i] = (char)('a' + (i * 7) % 26);
    }
    expected[size] = '\0';
    f = fopen("big.txt", "w");
    ASSERT_NOT_NULL(f);
    fwrite(expected, 1, size, f);
    fclose(f);

    data = read_file("big.txt", &len);
    ASSERT_NOT_NULL(data);
    ASSERT_EQ_INT(size, len);
    ASSERT_EQ_MEM(expected, size, data, len);
    ASSERT_EQ_INT('\0', data[size]);
    free(data);
    free(expected);
}

static void test_reads_binary_data_with_zero_bytes(void) {
    const char bytes[] = {'A', 0, 'B', 0, 0, '\n', (char)0xff, 'C'};
    size_t len = 0;
    char *data;
    FILE *f = fopen("data.bin", "wb");
    ASSERT_NOT_NULL(f);
    fwrite(bytes, 1, sizeof bytes, f);
    fclose(f);

    dirty_the_heap();
    data = read_file("data.bin", &len);
    clean_the_heap();
    ASSERT_NOT_NULL(data);
    ASSERT_EQ_MEM(bytes, sizeof bytes, data, len);
    ASSERT_EQ_INT('\0', data[len]);
    free(data);
}

static void test_reads_a_proc_file_that_reports_size_zero(void) {
    struct stat st;
    size_t len = 0;
    char *data;
    ASSERT_SYSCALL(stat("/proc/self/status", &st));
    ASSERT_EQ_INT(0, st.st_size); /* the kernel makes the text up as you read it */

    data = read_file("/proc/self/status", &len);
    ASSERT_NOT_NULL(data);
    ASSERT_TRUE(len > 100);
    ASSERT_EQ_INT(strlen(data), len);
    ASSERT_TRUE(strncmp(data, "Name:", 5) == 0);
    ASSERT_TRUE(strstr(data, "\nPid:") != NULL);
    free(data);
}

static void test_reads_data_that_arrives_in_pieces(void) {
    static const char *pieces[] = {"first piece, ", "second piece, ", "last piece\n"};
    int fds[2], status = 0;
    char path[64];
    size_t len = 0;
    char *data;
    pid_t pid;

    ASSERT_SYSCALL(pipe(fds));
    ASSERT_SYSCALL(pid = fork());
    if (pid == 0) {
        /* The writer: hand the data over in three separate writes. */
        struct timespec pause = {0, 30 * 1000 * 1000};
        size_t i;
        close(fds[0]);
        for (i = 0; i < 3; ++i) {
            if (write(fds[1], pieces[i], strlen(pieces[i])) == -1) {
                _exit(1);
            }
            nanosleep(&pause, NULL);
        }
        _exit(0);
    }
    close(fds[1]);

    /* Opening /proc/self/fd/N opens whatever descriptor N refers to: here,
     * the read end of the pipe. */
    snprintf(path, sizeof path, "/proc/self/fd/%d", fds[0]);
    data = read_file(path, &len);
    close(fds[0]);
    waitpid(pid, &status, 0);

    ASSERT_NOT_NULL(data);
    ASSERT_EQ_STR("first piece, second piece, last piece\n", data);
    ASSERT_EQ_INT(38, len);
    free(data);
}

static void test_closes_the_file_descriptor(void) {
    int before = lowest_free_fd(), i;
    size_t len;
    ladder_write_file("hello.txt", "hello\n");
    for (i = 0; i < 3; ++i) {
        char *data = read_file("hello.txt", &len);
        ASSERT_NOT_NULL(data);
        free(data);
    }
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_fails_with_enoent_when_the_file_is_missing(void) {
    ASSERT_ERRNO(try_read_file("missing.txt"), ENOENT);
}

static void test_fails_with_eisdir_and_closes_the_directory(void) {
    int before = lowest_free_fd();
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_ERRNO(try_read_file("folder"), EISDIR);
    ASSERT_EQ_INT(before, lowest_free_fd());
}

int main(void) {
    RUN_TEST(test_reads_a_small_text_file, "reads a small text file");
    RUN_TEST(test_reads_an_empty_file, "reads an empty file as an empty string");
    RUN_TEST(test_reads_a_file_larger_than_any_fixed_buffer,
             "reads a 1 MiB file, larger than any fixed buffer");
    RUN_TEST(test_reads_binary_data_with_zero_bytes,
             "reads binary data with zero bytes and reports the right length");
    RUN_TEST(test_reads_a_proc_file_that_reports_size_zero,
             "reads /proc/self/status, which reports a size of 0");
    RUN_TEST(test_reads_data_that_arrives_in_pieces,
             "reads everything from a pipe whose data arrives in pieces");
    RUN_TEST(test_closes_the_file_descriptor, "closes the file descriptor it opened");
    RUN_TEST(test_fails_with_enoent_when_the_file_is_missing,
             "returns NULL with errno ENOENT when the file is missing");
    RUN_TEST(test_fails_with_eisdir_and_closes_the_directory,
             "returns NULL with errno EISDIR for a directory, closing it");
    return ladder_done();
}
