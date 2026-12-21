#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "write_message.h"

/* The descriptor number the next open() would get: the lowest free one.
 * If write_message leaves a descriptor open, this number goes up. */
static int lowest_free_fd(void) {
    int fd = open("/dev/null", O_RDONLY);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

static void test_writes_a_message_to_a_new_file(void) {
    ASSERT_SYSCALL(write_message("note.txt", "hello, world\n"));
    ASSERT_FILE_EQ("note.txt", "hello, world\n");
}

static void test_writes_an_empty_message(void) {
    ASSERT_SYSCALL(write_message("empty.txt", ""));
    ASSERT_FILE_EQ("empty.txt", "");
}

static void test_writes_a_long_message_without_adding_anything(void) {
    size_t size = 200 * 1000, i;
    char *message = malloc(size + 1);
    ASSERT_NOT_NULL(message);
    for (i = 0; i < size; ++i) {
        message[i] = (char)('a' + i % 26);
    }
    message[size] = '\0';
    ASSERT_SYSCALL(write_message("long.txt", message));
    ASSERT_FILE_EQ("long.txt", message);
    free(message);
}

static void test_replaces_the_old_contents(void) {
    ladder_write_file("note.txt", "an old message that is much longer than the new one\n");
    ASSERT_SYSCALL(write_message("note.txt", "new\n"));
    ASSERT_FILE_EQ("note.txt", "new\n");
}

static void test_creates_the_file_with_mode_0644(void) {
    struct stat st;
    umask(0); /* no bits removed: the file gets exactly the mode open was given */
    ASSERT_SYSCALL(write_message("note.txt", "x"));
    ASSERT_SYSCALL(stat("note.txt", &st));
    ASSERT_EQ_OCT(0644, st.st_mode & 0777);
}

static void test_the_umask_removes_permission_bits(void) {
    struct stat st;
    umask(077);
    ASSERT_SYSCALL(write_message("private.txt", "secret"));
    ASSERT_SYSCALL(stat("private.txt", &st));
    ASSERT_EQ_OCT(0600, st.st_mode & 0777);
}

static void test_keeps_the_permissions_of_an_existing_file(void) {
    struct stat st;
    ladder_write_file("note.txt", "old");
    ASSERT_SYSCALL(chmod("note.txt", 0600));
    ASSERT_SYSCALL(write_message("note.txt", "new"));
    ASSERT_SYSCALL(stat("note.txt", &st));
    ASSERT_EQ_OCT(0600, st.st_mode & 0777);
    ASSERT_FILE_EQ("note.txt", "new");
}

static void test_closes_the_file_descriptor(void) {
    int before = lowest_free_fd(), i;
    for (i = 0; i < 3; ++i) {
        ASSERT_SYSCALL(write_message("note.txt", "again\n"));
    }
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_fails_with_enoent_when_the_directory_is_missing(void) {
    ASSERT_ERRNO(write_message("no/such/dir/note.txt", "hello\n"), ENOENT);
}

static void test_fails_with_eisdir_when_the_path_is_a_directory(void) {
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_ERRNO(write_message("folder", "hello\n"), EISDIR);
}

/* /dev/full acts like a full disk: open works, every write fails with ENOSPC. */
static void test_fails_with_enospc_when_the_disk_is_full_and_closes_the_file(void) {
    int before = lowest_free_fd();
    ASSERT_ERRNO(write_message("/dev/full", "this will not fit\n"), ENOSPC);
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_fails_with_eacces_for_a_read_only_file(void) {
    if (geteuid() == 0) {
        return; /* root ignores file permissions, so there is nothing to check */
    }
    ladder_write_file("locked.txt", "keep me\n");
    ASSERT_SYSCALL(chmod("locked.txt", 0444));
    ASSERT_ERRNO(write_message("locked.txt", "overwrite\n"), EACCES);
    ASSERT_FILE_EQ("locked.txt", "keep me\n");
}

int main(void) {
    RUN_TEST(test_writes_a_message_to_a_new_file, "writes a message to a new file");
    RUN_TEST(test_writes_an_empty_message, "writes an empty message (an empty file)");
    RUN_TEST(test_writes_a_long_message_without_adding_anything,
             "writes a long message exactly, adding nothing");
    RUN_TEST(test_replaces_the_old_contents, "replaces the old contents of an existing file");
    RUN_TEST(test_creates_the_file_with_mode_0644, "creates the file with mode 0644");
    RUN_TEST(test_the_umask_removes_permission_bits,
             "creates the file with mode 0600 when the umask is 077");
    RUN_TEST(test_keeps_the_permissions_of_an_existing_file,
             "keeps the permissions of an existing file");
    RUN_TEST(test_closes_the_file_descriptor, "closes the file descriptor it opened");
    RUN_TEST(test_fails_with_enoent_when_the_directory_is_missing,
             "fails with ENOENT when the directory does not exist");
    RUN_TEST(test_fails_with_eisdir_when_the_path_is_a_directory,
             "fails with EISDIR when the path is a directory");
    RUN_TEST(test_fails_with_enospc_when_the_disk_is_full_and_closes_the_file,
             "fails with ENOSPC when the disk is full, and still closes the file");
    RUN_TEST(test_fails_with_eacces_for_a_read_only_file,
             "fails with EACCES for a read-only file and leaves it alone");
    return ladder_done();
}
