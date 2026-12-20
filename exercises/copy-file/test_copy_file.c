#include "ladder.h"

#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "copy_file.h"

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
    for (i = 0; i < size; ++i) {
        data[i] = (char)('a' + (i * 7) % 26);
    }
    data[size] = '\0';
    f = fopen("big.txt", "w");
    fwrite(data, 1, size, f);
    fclose(f);

    ASSERT_SYSCALL(copy_file("big.txt", "out.txt"));
    copy = ladder_read_file("out.txt", &len);
    ASSERT_NOT_NULL(copy);
    ASSERT_EQ_INT(size, len);
    ASSERT_TRUE(memcmp(data, copy, size) == 0);
    free(copy);
    free(data);
}

static void test_copies_binary_data_with_zero_bytes(void) {
    const char data[] = {'A', 0, 'B', 0, 0, '\n', (char)0xff, 'C'};
    char *copy;
    size_t len = 0;
    FILE *f = fopen("bin", "wb");
    fwrite(data, 1, sizeof data, f);
    fclose(f);

    ASSERT_SYSCALL(copy_file("bin", "out"));
    copy = ladder_read_file("out", &len);
    ASSERT_NOT_NULL(copy);
    ASSERT_EQ_MEM(data, sizeof data, copy, len);
    free(copy);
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

static void test_fails_with_enoent_when_the_source_is_missing(void) {
    ASSERT_ERRNO(copy_file("missing.txt", "out.txt"), ENOENT);
    ASSERT_ERRNO(access("out.txt", F_OK), ENOENT);
}

static void test_fails_when_the_destination_directory_is_missing(void) {
    ladder_write_file("in.txt", "data\n");
    ASSERT_ERRNO(copy_file("in.txt", "no/such/dir/out.txt"), ENOENT);
}

static void test_fails_with_eisdir_when_the_source_is_a_directory(void) {
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_ERRNO(copy_file("folder", "out.txt"), EISDIR);
}

int main(void) {
    RUN_TEST(test_copies_a_small_file, "copies a small file");
    RUN_TEST(test_copies_an_empty_file, "copies an empty file");
    RUN_TEST(test_copies_a_file_larger_than_one_read, "copies a file larger than one read()");
    RUN_TEST(test_copies_binary_data_with_zero_bytes, "copies binary data, including zero bytes");
    RUN_TEST(test_replaces_the_old_contents_of_the_destination,
             "replaces the old contents of the destination");
    RUN_TEST(test_creates_the_destination_with_mode_0644, "creates the destination with mode 0644");
    RUN_TEST(test_fails_with_enoent_when_the_source_is_missing,
             "fails with ENOENT when the source is missing");
    RUN_TEST(test_fails_when_the_destination_directory_is_missing,
             "fails with ENOENT when the destination's directory is missing");
    RUN_TEST(test_fails_with_eisdir_when_the_source_is_a_directory,
             "fails with EISDIR when the source is a directory");
    return ladder_done();
}
