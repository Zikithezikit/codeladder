#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "file_info.h"

/* The enumerator's name, so a wrong kind fails with "KIND_SYMLINK", not "2". */
static const char *kind_name(enum file_kind kind) {
    switch (kind) {
    case KIND_REGULAR:
        return "KIND_REGULAR";
    case KIND_DIRECTORY:
        return "KIND_DIRECTORY";
    case KIND_SYMLINK:
        return "KIND_SYMLINK";
    case KIND_FIFO:
        return "KIND_FIFO";
    case KIND_OTHER:
        return "KIND_OTHER";
    }
    return "(not a file_kind value)";
}

/* A struct full of values no correct call would produce, to see what was filled in. */
static struct file_info sentinel(void) {
    struct file_info info;
    info.kind = (enum file_kind)42;
    info.size = -42;
    info.permissions = 0xdead;
    info.links = 4242;
    return info;
}

static void test_describes_a_regular_file(void) {
    struct file_info info = sentinel();
    ladder_write_file("notes.txt", "hello\n");
    ASSERT_SYSCALL(chmod("notes.txt", 0640));
    ASSERT_SYSCALL(file_info("notes.txt", 1, &info));
    ASSERT_EQ_STR("KIND_REGULAR", kind_name(info.kind));
    ASSERT_EQ_INT(6, info.size);
    ASSERT_EQ_OCT(0640, info.permissions);
    ASSERT_EQ_INT(1, info.links);
}

static void test_reports_only_the_permission_bits(void) {
    struct file_info info = sentinel();
    ladder_write_file("script.sh", "#!/bin/sh\n");
    ASSERT_SYSCALL(chmod("script.sh", 0755));
    ASSERT_SYSCALL(file_info("script.sh", 0, &info));
    ASSERT_EQ_OCT(0755, info.permissions);
    ASSERT_SYSCALL(chmod("script.sh", 0400));
    ASSERT_SYSCALL(file_info("script.sh", 0, &info));
    ASSERT_EQ_OCT(0400, info.permissions);
    /* The sticky bit (as on /tmp) is one of the 12 permission bits too. */
    ASSERT_SYSCALL(mkdir("shared", 0700));
    ASSERT_SYSCALL(chmod("shared", 01777));
    ASSERT_SYSCALL(file_info("shared", 0, &info));
    ASSERT_EQ_OCT(01777, info.permissions);
}

static void test_describes_a_directory(void) {
    struct file_info info = sentinel();
    int fd, r;
    ASSERT_SYSCALL(mkdir("folder", 0700));
    ASSERT_SYSCALL(chmod("folder", 0750));
    ASSERT_SYSCALL(file_info("folder", 1, &info));
    ASSERT_EQ_STR("KIND_DIRECTORY", kind_name(info.kind));
    ASSERT_EQ_OCT(0750, info.permissions);

    info = sentinel();
    ASSERT_SYSCALL(fd = open("folder", O_RDONLY));
    r = file_info_fd(fd, &info);
    close(fd);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_STR("KIND_DIRECTORY", kind_name(info.kind));
}

static void test_counts_hard_links(void) {
    struct file_info info = sentinel();
    ladder_write_file("original", "data");
    ASSERT_SYSCALL(link("original", "second-name"));
    ASSERT_SYSCALL(file_info("original", 1, &info));
    ASSERT_EQ_INT(2, info.links);
    ASSERT_SYSCALL(file_info("second-name", 1, &info));
    ASSERT_EQ_INT(2, info.links);
    ASSERT_EQ_STR("KIND_REGULAR", kind_name(info.kind));
    ASSERT_EQ_INT(4, info.size);
}

static void test_follows_a_symbolic_link_when_asked(void) {
    struct file_info info = sentinel();
    ladder_write_file("target.txt", "twelve bytes");
    ASSERT_SYSCALL(symlink("target.txt", "link"));
    ASSERT_SYSCALL(file_info("link", 1, &info));
    ASSERT_EQ_STR("KIND_REGULAR", kind_name(info.kind));
    ASSERT_EQ_INT(12, info.size);
}

static void test_describes_the_link_itself_when_not_following(void) {
    struct file_info info = sentinel();
    ladder_write_file("target.txt", "twelve bytes");
    ASSERT_SYSCALL(symlink("target.txt", "link"));
    ASSERT_SYSCALL(file_info("link", 0, &info));
    ASSERT_EQ_STR("KIND_SYMLINK", kind_name(info.kind));
    /* A symbolic link's size is the length of the path it stores. */
    ASSERT_EQ_INT(strlen("target.txt"), info.size);
}

static void test_handles_a_dangling_symbolic_link(void) {
    struct file_info info = sentinel();
    ASSERT_SYSCALL(symlink("nowhere.txt", "dangling"));
    ASSERT_SYSCALL(file_info("dangling", 0, &info));
    ASSERT_EQ_STR("KIND_SYMLINK", kind_name(info.kind));
    ASSERT_ERRNO(file_info("dangling", 1, &info), ENOENT);
}

static void test_recognizes_a_fifo_and_a_device(void) {
    struct file_info info = sentinel();
    ASSERT_SYSCALL(mkfifo("pipe", 0600));
    ASSERT_SYSCALL(file_info("pipe", 0, &info));
    ASSERT_EQ_STR("KIND_FIFO", kind_name(info.kind));
    ASSERT_SYSCALL(file_info("/dev/null", 1, &info));
    ASSERT_EQ_STR("KIND_OTHER", kind_name(info.kind));
}

static void test_describes_an_open_file_descriptor(void) {
    struct file_info info = sentinel();
    int fd, r;
    /* Write one byte at offset 1 MiB: the size counts the hole too. */
    ASSERT_SYSCALL(fd = open("sparse.bin", O_WRONLY | O_CREAT | O_TRUNC, 0600));
    ASSERT_SYSCALL(lseek(fd, 1024 * 1024, SEEK_SET));
    ASSERT_EQ_INT(1, write(fd, "!", 1));
    ASSERT_SYSCALL(close(fd));

    ASSERT_SYSCALL(fd = open("sparse.bin", O_RDONLY));
    r = file_info_fd(fd, &info);
    close(fd);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_STR("KIND_REGULAR", kind_name(info.kind));
    ASSERT_EQ_INT(1024 * 1024 + 1, info.size);
    ASSERT_EQ_OCT(0600, info.permissions);
}

static void test_fails_for_a_missing_path(void) {
    struct file_info info = sentinel();
    ASSERT_ERRNO(file_info("missing.txt", 1, &info), ENOENT);
    ASSERT_ERRNO(file_info("missing.txt", 0, &info), ENOENT);
    ladder_write_file("plain.txt", "x");
    ASSERT_ERRNO(file_info("plain.txt/inside", 1, &info), ENOTDIR);
    /* On failure the struct is left alone. */
    ASSERT_EQ_INT(-42, info.size);
    ASSERT_EQ_INT(4242, info.links);
}

static void test_fails_with_ebadf_for_a_closed_descriptor(void) {
    struct file_info info = sentinel();
    int fd;
    ASSERT_SYSCALL(fd = open(".", O_RDONLY));
    ASSERT_SYSCALL(close(fd));
    ASSERT_ERRNO(file_info_fd(fd, &info), EBADF);
    /* On failure the struct is left alone. */
    ASSERT_EQ_INT(-42, info.size);
    ASSERT_EQ_INT(4242, info.links);
}

int main(void) {
    RUN_TEST(test_describes_a_regular_file, "describes a regular file: kind, size, permissions, links");
    RUN_TEST(test_reports_only_the_permission_bits,
             "reports only the permission bits, not the file type bits");
    RUN_TEST(test_describes_a_directory, "describes a directory, by path and by descriptor");
    RUN_TEST(test_counts_hard_links, "counts hard links");
    RUN_TEST(test_follows_a_symbolic_link_when_asked,
             "follows a symbolic link when follow_links is nonzero");
    RUN_TEST(test_describes_the_link_itself_when_not_following,
             "describes the link itself when follow_links is zero");
    RUN_TEST(test_handles_a_dangling_symbolic_link,
             "handles a dangling symbolic link (ENOENT only when following it)");
    RUN_TEST(test_recognizes_a_fifo_and_a_device, "recognizes a FIFO and a device");
    RUN_TEST(test_describes_an_open_file_descriptor,
             "describes an open file descriptor, holes included in the size");
    RUN_TEST(test_fails_for_a_missing_path,
             "fails with ENOENT or ENOTDIR for a bad path and leaves the struct alone");
    RUN_TEST(test_fails_with_ebadf_for_a_closed_descriptor,
             "fails with EBADF for a closed descriptor");
    return ladder_done();
}
