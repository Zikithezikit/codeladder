#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "copy_file.h"

/* The descriptor number the next open() would get: the lowest free one.
 * If copy_file leaves a descriptor open, this number goes up. */
static int lowest_free_fd(void) {
    int fd = open("/dev/null", O_RDONLY);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

static void test_copies_a_small_file(void) {
    ladder_write_file("in.txt", "hello, world\n");
    ASSERT_SYSCALL(copy_file("in.txt", "out.txt"));
    ASSERT_FILE_EQ("out.txt", "hello, world\n");
}

static void test_copies_an_empty_file(void) {
    ladder_write_file("empty.txt", "");
    ASSERT_SYSCALL(copy_file("empty.txt", "out.txt"));
    ASSERT_FILE_EQ("out.txt", "");
}

static void test_copies_a_file_larger_than_one_read(void) {
    size_t size = 1024 * 1024 + 7, i, len = 0;
    char *data = malloc(size + 1);
    char *copy;
    FILE *f;
    ASSERT_NOT_NULL(data);
    for (i = 0; i < size; ++i) {
        data[i] = (char)('a' + (i * 7) % 26);
    }
    data[size] = '\0';
    f = fopen("big.txt", "w");
    ASSERT_NOT_NULL(f);
    fwrite(data, 1, size, f);
    fclose(f);

    ASSERT_SYSCALL(copy_file("big.txt", "out.txt"));
    copy = ladder_read_file("out.txt", &len);
    ASSERT_NOT_NULL(copy);
    ASSERT_EQ_MEM(data, size, copy, len);
    free(copy);
    free(data);
}

static void test_copies_binary_data_with_zero_bytes(void) {
    const char data[] = {'A', 0, 'B', 0, 0, '\n', (char)0xff, 'C'};
    char *copy;
    size_t len = 0;
    FILE *f = fopen("bin", "wb");
    ASSERT_NOT_NULL(f);
    fwrite(data, 1, sizeof data, f);
    fclose(f);

    ASSERT_SYSCALL(copy_file("bin", "out"));
    copy = ladder_read_file("out", &len);
    ASSERT_NOT_NULL(copy);
    ASSERT_EQ_MEM(data, sizeof data, copy, len);
    free(copy);
}

static void test_copies_data_that_arrives_in_pieces(void) {
    static const char *pieces[] = {"first piece, ", "second piece, ", "last piece\n"};
    int fds[2], status = 0, result;
    char path[64];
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
     * the read end of the pipe. Each read() gets only the piece written so
     * far, so a short read does not mean the end. */
    snprintf(path, sizeof path, "/proc/self/fd/%d", fds[0]);
    result = copy_file(path, "out.txt");
    close(fds[0]);
    waitpid(pid, &status, 0);

    ASSERT_EQ_INT(0, result);
    ASSERT_FILE_EQ("out.txt", "first piece, second piece, last piece\n");
}

static void test_replaces_the_old_contents_of_the_destination(void) {
    ladder_write_file("in.txt", "short\n");
    ladder_write_file("out.txt", "this text is much longer than the new contents\n");
    ASSERT_SYSCALL(copy_file("in.txt", "out.txt"));
    ASSERT_FILE_EQ("out.txt", "short\n");
}

static void test_creates_the_destination_with_mode_0644(void) {
    struct stat st;
    umask(0); /* no bits removed: the file gets exactly the mode open was given */
    ladder_write_file("in.txt", "x");
    ASSERT_SYSCALL(copy_file("in.txt", "out.txt"));
    ASSERT_SYSCALL(stat("out.txt", &st));
    ASSERT_EQ_OCT(0644, st.st_mode & 0777);
}

static void test_closes_both_file_descriptors(void) {
    int before = lowest_free_fd(), i;
    ladder_write_file("in.txt", "hello\n");
    for (i = 0; i < 3; ++i) {
        ASSERT_SYSCALL(copy_file("in.txt", "out.txt"));
    }
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_fails_with_enoent_when_the_source_is_missing(void) {
    ASSERT_ERRNO(copy_file("missing.txt", "out.txt"), ENOENT);
    ASSERT_ERRNO(access("out.txt", F_OK), ENOENT);
}

static void test_fails_when_the_destination_directory_is_missing(void) {
    int before = lowest_free_fd();
    ladder_write_file("in.txt", "data\n");
    ASSERT_ERRNO(copy_file("in.txt", "no/such/dir/out.txt"), ENOENT);
    ASSERT_EQ_INT(before, lowest_free_fd()); /* the source was closed */
}

static void test_fails_with_eisdir_when_the_source_is_a_directory(void) {
    int before = lowest_free_fd();
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_ERRNO(copy_file("folder", "out.txt"), EISDIR);
    ASSERT_EQ_INT(before, lowest_free_fd()); /* both files were closed */
}

/* /dev/full acts like a full disk: open works, every write fails with ENOSPC. */
static void test_fails_with_enospc_when_the_disk_is_full(void) {
    int before = lowest_free_fd();
    ladder_write_file("in.txt", "this will not fit\n");
    ASSERT_ERRNO(copy_file("in.txt", "/dev/full"), ENOSPC);
    ASSERT_EQ_INT(before, lowest_free_fd()); /* both files were closed */
}

int main(void) {
    RUN_TEST(test_copies_a_small_file, "copies a small file");
    RUN_TEST(test_copies_an_empty_file, "copies an empty file");
    RUN_TEST(test_copies_a_file_larger_than_one_read, "copies a file larger than one read()");
    RUN_TEST(test_copies_binary_data_with_zero_bytes, "copies binary data, including zero bytes");
    RUN_TEST(test_copies_data_that_arrives_in_pieces,
             "copies everything from a pipe whose data arrives in pieces");
    RUN_TEST(test_replaces_the_old_contents_of_the_destination,
             "replaces the old contents of the destination");
    RUN_TEST(test_creates_the_destination_with_mode_0644, "creates the destination with mode 0644");
    RUN_TEST(test_closes_both_file_descriptors, "closes both file descriptors it opened");
    RUN_TEST(test_fails_with_enoent_when_the_source_is_missing,
             "fails with ENOENT when the source is missing, without creating the destination");
    RUN_TEST(test_fails_when_the_destination_directory_is_missing,
             "fails with ENOENT when the destination's directory is missing, closing the source");
    RUN_TEST(test_fails_with_eisdir_when_the_source_is_a_directory,
             "fails with EISDIR when the source is a directory, closing both files");
    RUN_TEST(test_fails_with_enospc_when_the_disk_is_full,
             "fails with ENOSPC when the disk is full, closing both files");
    return ladder_done();
}
