#include "ladder.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#include "make_directories.h"

static int is_directory(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0 && S_ISDIR(st.st_mode);
}

/* The permission bits of path, or -1 if it does not exist. */
static int mode_of(const char *path) {
    struct stat st;
    return stat(path, &st) == 0 ? (int)(st.st_mode & 07777) : -1;
}

static void test_creates_one_directory(void) {
    ASSERT_SYSCALL(make_directories("photos", 0755));
    ASSERT_TRUE(is_directory("photos"));
}

static void test_creates_every_missing_parent(void) {
    ASSERT_SYSCALL(make_directories("a/b/c/d", 0755));
    ASSERT_TRUE(is_directory("a"));
    ASSERT_TRUE(is_directory("a/b"));
    ASSERT_TRUE(is_directory("a/b/c"));
    ASSERT_TRUE(is_directory("a/b/c/d"));
}

static void test_succeeds_when_some_or_all_directories_exist(void) {
    ASSERT_SYSCALL(mkdir("a", 0755));
    ASSERT_SYSCALL(make_directories("a/b", 0755));
    ASSERT_TRUE(is_directory("a/b"));
    ASSERT_SYSCALL(make_directories("a/b", 0755));
    ASSERT_SYSCALL(make_directories("a", 0755));
    ASSERT_SYSCALL(make_directories(".", 0755));
}

static void test_handles_repeated_and_trailing_slashes(void) {
    ASSERT_SYSCALL(make_directories("x//y///z/", 0755));
    ASSERT_TRUE(is_directory("x/y/z"));
    ASSERT_SYSCALL(make_directories("x/y/z//", 0755));
}

static void test_works_with_an_absolute_path(void) {
    char cwd[3000], path[4096];
    ASSERT_NOT_NULL(getcwd(cwd, sizeof cwd));
    snprintf(path, sizeof path, "%s/abs/one/two", cwd);
    ASSERT_SYSCALL(make_directories(path, 0755));
    ASSERT_TRUE(is_directory("abs/one/two"));
    ASSERT_SYSCALL(make_directories("/", 0755));
}

static void test_gives_new_directories_the_mode_and_leaves_old_ones_alone(void) {
    umask(0);
    ASSERT_SYSCALL(mkdir("old", 0700));
    ASSERT_SYSCALL(make_directories("old/new/newer", 0751));
    ASSERT_EQ_OCT(0700, mode_of("old"));
    ASSERT_EQ_OCT(0751, mode_of("old/new"));
    ASSERT_EQ_OCT(0751, mode_of("old/new/newer"));
}

static void test_lets_the_umask_apply(void) {
    umask(027);
    ASSERT_SYSCALL(make_directories("p/q", 0777));
    ASSERT_EQ_OCT(0750, mode_of("p"));
    ASSERT_EQ_OCT(0750, mode_of("p/q"));
}

static void test_accepts_a_symbolic_link_to_a_directory(void) {
    ASSERT_SYSCALL(mkdir("real", 0755));
    ASSERT_SYSCALL(symlink("real", "alias"));
    ASSERT_SYSCALL(make_directories("alias", 0755));
    ASSERT_SYSCALL(make_directories("alias/inside", 0755));
    ASSERT_TRUE(is_directory("real/inside"));
}

static void test_fails_with_eexist_when_the_path_is_a_file(void) {
    ladder_write_file("notes.txt", "keep me\n");
    ASSERT_ERRNO(make_directories("notes.txt", 0755), EEXIST);
    ASSERT_FILE_EQ("notes.txt", "keep me\n");
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ladder_write_file("dir/file", "");
    ASSERT_ERRNO(make_directories("dir/file/", 0755), EEXIST);
}

static void test_fails_with_enotdir_when_a_parent_is_a_file(void) {
    ladder_write_file("notes.txt", "keep me\n");
    ASSERT_ERRNO(make_directories("notes.txt/sub/deeper", 0755), ENOTDIR);
    ASSERT_FILE_EQ("notes.txt", "keep me\n");
}

static void test_reports_the_first_mkdir_error(void) {
    /* root may write anywhere, so this test means nothing when run as root. */
    if (geteuid() == 0) {
        return;
    }
    ASSERT_SYSCALL(mkdir("locked", 0755));
    ASSERT_SYSCALL(chmod("locked", 0555));
    /* mkdir("locked/a") fails with EACCES: that is the error to report,
     * not the ENOENT that mkdir("locked/a/b") would give afterwards. */
    ASSERT_ERRNO(make_directories("locked/a/b", 0755), EACCES);
    ASSERT_FALSE(is_directory("locked/a"));
    chmod("locked", 0755);
}

static void test_fails_with_enoent_for_an_empty_path(void) {
    ASSERT_ERRNO(make_directories("", 0755), ENOENT);
}

int main(void) {
    RUN_TEST(test_creates_one_directory, "creates one directory");
    RUN_TEST(test_creates_every_missing_parent, "creates every missing parent");
    RUN_TEST(test_succeeds_when_some_or_all_directories_exist,
             "succeeds when some or all of the directories exist");
    RUN_TEST(test_handles_repeated_and_trailing_slashes, "handles repeated and trailing slashes");
    RUN_TEST(test_works_with_an_absolute_path, "works with an absolute path");
    RUN_TEST(test_gives_new_directories_the_mode_and_leaves_old_ones_alone,
             "gives new directories the mode and leaves existing ones alone");
    RUN_TEST(test_lets_the_umask_apply, "lets the umask apply to the mode");
    RUN_TEST(test_accepts_a_symbolic_link_to_a_directory,
             "accepts a symbolic link to a directory as a component");
    RUN_TEST(test_fails_with_eexist_when_the_path_is_a_file,
             "fails with EEXIST when the path itself is a file");
    RUN_TEST(test_fails_with_enotdir_when_a_parent_is_a_file,
             "fails with ENOTDIR when a parent is a file");
    RUN_TEST(test_reports_the_first_mkdir_error,
             "stops at the first mkdir error and reports it (EACCES)");
    RUN_TEST(test_fails_with_enoent_for_an_empty_path, "fails with ENOENT for an empty path");
    return ladder_done();
}
