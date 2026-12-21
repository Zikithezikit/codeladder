#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "explain_errno.h"

/* While capturing, standard error (fd 2) goes to the file stderr.txt. */
static int saved_stderr = -1;

static int capture_stderr(void) {
    int fd;
    fflush(stderr);
    saved_stderr = dup(2);
    if (saved_stderr == -1) {
        return -1;
    }
    fd = open("stderr.txt", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (fd == -1 || dup2(fd, 2) == -1) {
        return -1;
    }
    close(fd);
    return 0;
}

static void restore_stderr(void) {
    fflush(stderr);
    clearerr(stderr);
    dup2(saved_stderr, 2);
    close(saved_stderr);
    saved_stderr = -1;
}

/* The descriptor number the next open() would get: the lowest free one. */
static int lowest_free_fd(void) {
    int fd = open("/dev/null", O_RDONLY);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

static void test_try_open_returns_0_and_closes_the_file(void) {
    int before = lowest_free_fd();
    ladder_write_file("here.txt", "hello\n");
    errno = EIO; /* a stale value from some earlier failure */
    ASSERT_EQ_ERRNO(0, try_open("here.txt", O_RDONLY));
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_try_open_returns_enoent_for_a_missing_file(void) {
    ASSERT_EQ_ERRNO(ENOENT, try_open("missing.txt", O_RDONLY));
}

static void test_try_open_returns_enotdir_when_a_component_is_a_file(void) {
    ladder_write_file("file.txt", "not a directory\n");
    ASSERT_EQ_ERRNO(ENOTDIR, try_open("file.txt/inside.txt", O_RDONLY));
}

static void test_try_open_returns_eisdir_when_writing_a_directory(void) {
    ASSERT_SYSCALL(mkdir("folder", 0755));
    ASSERT_EQ_ERRNO(0, try_open("folder", O_RDONLY));
    ASSERT_EQ_ERRNO(EISDIR, try_open("folder", O_WRONLY));
}

static void test_try_open_returns_eexist_for_an_exclusive_create(void) {
    ASSERT_EQ_ERRNO(0, try_open("new.txt", O_WRONLY | O_CREAT | O_EXCL));
    ASSERT_EQ_ERRNO(EEXIST, try_open("new.txt", O_WRONLY | O_CREAT | O_EXCL));
}

static void test_try_open_creates_a_file_with_mode_0644(void) {
    struct stat st;
    umask(0); /* so the mode passed to open() is the file's mode */
    ASSERT_EQ_ERRNO(0, try_open("created.txt", O_WRONLY | O_CREAT));
    ASSERT_SYSCALL(stat("created.txt", &st));
    ASSERT_EQ_OCT(0644, st.st_mode & 07777);
}

static void test_try_open_returns_eacces_for_an_unreadable_file(void) {
    if (geteuid() == 0) {
        return; /* root ignores file permissions, so there is nothing to check */
    }
    ladder_write_file("secret.txt", "top secret\n");
    ASSERT_SYSCALL(chmod("secret.txt", 0200));
    ASSERT_EQ_ERRNO(EACCES, try_open("secret.txt", O_RDONLY));
    ASSERT_EQ_ERRNO(0, try_open("secret.txt", O_WRONLY));
}

static void test_print_error_writes_the_context_and_the_message(void) {
    char expected[512];
    snprintf(expected, sizeof expected, "config.txt: %s\n", strerror(ENOENT));
    ASSERT_SYSCALL(capture_stderr());
    errno = ENOENT;
    print_error("config.txt");
    restore_stderr();
    ASSERT_FILE_EQ("stderr.txt", expected);
}

static void test_print_error_describes_each_errno_value(void) {
    static const int errors[] = {EACCES, EISDIR, EEXIST, ENOSPC, EINTR, EPIPE};
    char expected[2048] = "";
    size_t i;
    for (i = 0; i < sizeof errors / sizeof errors[0]; ++i) {
        size_t used = strlen(expected);
        snprintf(expected + used, sizeof expected - used, "step %d: %s\n", (int)i,
                 strerror(errors[i]));
    }
    ASSERT_SYSCALL(capture_stderr());
    for (i = 0; i < sizeof errors / sizeof errors[0]; ++i) {
        char context[32];
        snprintf(context, sizeof context, "step %d", (int)i);
        errno = errors[i];
        print_error(context);
    }
    restore_stderr();
    ASSERT_FILE_EQ("stderr.txt", expected);
}

static void test_print_error_without_a_context(void) {
    char expected[512];
    snprintf(expected, sizeof expected, "%s\n%s\n", strerror(EACCES), strerror(ENOTDIR));
    ASSERT_SYSCALL(capture_stderr());
    errno = EACCES;
    print_error(NULL);
    errno = ENOTDIR;
    print_error("");
    restore_stderr();
    ASSERT_FILE_EQ("stderr.txt", expected);
}

static void test_print_error_leaves_errno_unchanged(void) {
    char expected[512];
    int after;
    snprintf(expected, sizeof expected, "open: %s\n", strerror(EACCES));
    ASSERT_SYSCALL(capture_stderr());
    errno = EACCES;
    print_error("open");
    after = errno;
    restore_stderr();
    ASSERT_FILE_EQ("stderr.txt", expected);
    ASSERT_EQ_ERRNO(EACCES, after);
}

static void test_print_error_keeps_errno_when_stderr_is_closed(void) {
    char expected[512];
    int saved, after;
    ASSERT_SYSCALL(saved = dup(2));
    snprintf(expected, sizeof expected, "second try: %s\n", strerror(ENOENT));

    fflush(stderr);
    close(2); /* now writing to standard error fails with EBADF */
    errno = ENOENT;
    print_error("first try");
    after = errno;
    dup2(saved, 2);
    close(saved);
    clearerr(stderr);

    /* Describe errno again, now that standard error works: it must still
     * be ENOENT, not the EBADF from the failed write. */
    ASSERT_SYSCALL(capture_stderr());
    errno = after;
    print_error("second try");
    restore_stderr();
    ASSERT_EQ_ERRNO(ENOENT, after); /* not EBADF */
    ASSERT_FILE_EQ("stderr.txt", expected);
}

int main(void) {
    RUN_TEST(test_try_open_returns_0_and_closes_the_file,
             "try_open returns 0 for a file that opens, ignoring a stale errno, and closes it");
    RUN_TEST(test_try_open_returns_enoent_for_a_missing_file,
             "try_open returns ENOENT for a missing file");
    RUN_TEST(test_try_open_returns_enotdir_when_a_component_is_a_file,
             "try_open returns ENOTDIR when a path component is a file");
    RUN_TEST(test_try_open_returns_eisdir_when_writing_a_directory,
             "try_open returns EISDIR when opening a directory for writing");
    RUN_TEST(test_try_open_returns_eexist_for_an_exclusive_create,
             "try_open returns EEXIST for O_CREAT | O_EXCL on an existing file");
    RUN_TEST(test_try_open_creates_a_file_with_mode_0644,
             "try_open passes mode 0644, so O_CREAT makes an rw-r--r-- file");
    RUN_TEST(test_try_open_returns_eacces_for_an_unreadable_file,
             "try_open returns EACCES for a file without read permission");
    RUN_TEST(test_print_error_writes_the_context_and_the_message,
             "print_error writes \"context: strerror(errno)\" to standard error");
    RUN_TEST(test_print_error_describes_each_errno_value,
             "print_error describes whatever errno holds");
    RUN_TEST(test_print_error_without_a_context,
             "print_error prints just the message for a NULL or empty context");
    RUN_TEST(test_print_error_leaves_errno_unchanged, "print_error leaves errno unchanged");
    RUN_TEST(test_print_error_keeps_errno_when_stderr_is_closed,
             "print_error keeps errno even when writing to standard error fails");
    return ladder_done();
}
