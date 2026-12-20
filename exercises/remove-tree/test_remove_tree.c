#include "ladder.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#include "remove_tree.h"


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

static int exists(const char *path) {
    struct stat st;
    return lstat(path, &st) == 0;
}

static void test_removes_a_single_file(void) {
    ladder_write_file("file.txt", "bye\n");
    ASSERT_SYSCALL(remove_tree("file.txt"));
    ASSERT_FALSE(exists("file.txt"));
}

static void test_removes_an_empty_directory(void) {
    ASSERT_SYSCALL(mkdir("empty", 0755));
    ASSERT_SYSCALL(remove_tree("empty"));
    ASSERT_FALSE(exists("empty"));
}

static void test_removes_a_nested_tree(void) {
    ASSERT_SYSCALL(mkdir("project", 0755));
    ASSERT_SYSCALL(mkdir("project/src", 0755));
    ASSERT_SYSCALL(mkdir("project/src/lib", 0755));
    ASSERT_SYSCALL(mkdir("project/empty", 0755));
    ladder_write_file("project/README", "read me\n");
    ladder_write_file("project/.hidden", "secret\n");
    ladder_write_file("project/src/main.c", "int main(void) { return 0; }\n");
    ladder_write_file("project/src/lib/util.c", "\n");
    ladder_write_file("sibling.txt", "stays\n");

    ASSERT_SYSCALL(remove_tree("project"));
    ASSERT_FALSE(exists("project"));
    ASSERT_FILE_EQ("sibling.txt", "stays\n");
}

static void test_removes_a_deep_tree(void) {
    char path[1024] = "deep";
    int i;
    ASSERT_SYSCALL(mkdir(path, 0755));
    for (i = 0; i < 40; ++i) {
        strcat(path, "/d");
        ASSERT_SYSCALL(mkdir(path, 0755));
    }
    strcat(path, "/bottom.txt");
    ladder_write_file(path, "deepest\n");
    ASSERT_SYSCALL(remove_tree("deep"));
    ASSERT_FALSE(exists("deep"));
}

static void test_removes_a_wide_directory(void) {
    char name[64];
    int i;
    ASSERT_SYSCALL(mkdir("wide", 0755));
    for (i = 0; i < 200; ++i) {
        snprintf(name, sizeof name, "wide/file-%03d", i);
        ladder_write_file(name, "x");
    }
    ASSERT_SYSCALL(remove_tree("wide"));
    ASSERT_FALSE(exists("wide"));
}

static void test_does_not_follow_a_link_inside_the_tree(void) {
    ASSERT_SYSCALL(mkdir("keep", 0755));
    ladder_write_file("keep/precious.txt", "do not delete\n");
    ASSERT_SYSCALL(mkdir("trash", 0755));
    ASSERT_SYSCALL(symlink("../keep", "trash/link-to-keep"));
    ASSERT_SYSCALL(symlink("../keep/precious.txt", "trash/link-to-file"));

    ASSERT_SYSCALL(remove_tree("trash"));
    ASSERT_FALSE(exists("trash"));
    ASSERT_FILE_EQ("keep/precious.txt", "do not delete\n");
}

static void test_removes_a_link_given_as_the_path_but_not_its_target(void) {
    ASSERT_SYSCALL(mkdir("keep", 0755));
    ladder_write_file("keep/precious.txt", "do not delete\n");
    ASSERT_SYSCALL(symlink("keep", "shortcut"));

    ASSERT_SYSCALL(remove_tree("shortcut"));
    ASSERT_FALSE(exists("shortcut"));
    ASSERT_FILE_EQ("keep/precious.txt", "do not delete\n");
}

static void test_removes_dangling_links_and_fifos(void) {
    ASSERT_SYSCALL(mkdir("odd", 0755));
    ASSERT_SYSCALL(symlink("does-not-exist", "odd/dangling"));
    ASSERT_SYSCALL(mkfifo("odd/pipe", 0600));
    ASSERT_SYSCALL(remove_tree("odd"));
    ASSERT_FALSE(exists("odd"));
}

static void test_fails_with_enoent_for_a_missing_path(void) {
    ASSERT_ERRNO(remove_tree("missing"), ENOENT);
}

static void test_fails_with_enotdir_when_a_file_is_used_as_a_directory(void) {
    ladder_write_file("plain.txt", "stays\n");
    ASSERT_ERRNO(remove_tree("plain.txt/inside"), ENOTDIR);
    ASSERT_FILE_EQ("plain.txt", "stays\n");
}

static void test_stops_at_the_first_error(void) {
    /* root may delete anywhere, so this test means nothing when run as root. */
    if (geteuid() == 0) {
        return;
    }
    ASSERT_SYSCALL(mkdir("tree", 0755));
    ASSERT_SYSCALL(mkdir("tree/locked", 0755));
    ladder_write_file("tree/locked/file.txt", "cannot be removed\n");
    ASSERT_SYSCALL(chmod("tree/locked", 0555));
    /* unlink("tree/locked/file.txt") fails with EACCES: that is the error to
     * report, not the ENOTEMPTY that the rmdir calls would give afterwards. */
    ASSERT_ERRNO(remove_tree("tree"), EACCES);
    ASSERT_FILE_EQ("tree/locked/file.txt", "cannot be removed\n");
    chmod("tree/locked", 0755);
}

static void test_closes_every_directory_it_opens(void) {
    struct rlimit old, low;
    int i, r = 0, err = 0;
    const char *last_call = "";
    /* With at most 32 descriptors, 50 calls that each leak one must fail. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NOFILE, &old));
    low = old;
    low.rlim_cur = 32;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NOFILE, &low));
    for (i = 0; i < 50 && r == 0; ++i) {
        last_call = "mkdir(\"t\", 0755)";
        r = mkdir("t", 0755);
        if (r == 0) {
            last_call = "mkdir(\"t/sub\", 0755)";
            r = mkdir("t/sub", 0755);
        }
        if (r == 0) {
            last_call = "remove_tree(\"t\")";
            errno = 0;
            r = remove_tree("t");
        }
        err = errno;
    }
    setrlimit(RLIMIT_NOFILE, &old);
    ASSERT_SAVED_SYSCALL(r, err, last_call);
    ASSERT_FALSE(exists("t"));
}

int main(void) {
    RUN_TEST(test_removes_a_single_file, "removes a single file");
    RUN_TEST(test_removes_an_empty_directory, "removes an empty directory");
    RUN_TEST(test_removes_a_nested_tree, "removes a nested tree and nothing else");
    RUN_TEST(test_removes_a_deep_tree, "removes a tree 40 directories deep");
    RUN_TEST(test_removes_a_wide_directory, "removes a directory with 200 files");
    RUN_TEST(test_does_not_follow_a_link_inside_the_tree,
             "does not follow symbolic links inside the tree");
    RUN_TEST(test_removes_a_link_given_as_the_path_but_not_its_target,
             "removes a link to a directory, not the directory");
    RUN_TEST(test_removes_dangling_links_and_fifos, "removes dangling links and FIFOs");
    RUN_TEST(test_fails_with_enoent_for_a_missing_path, "fails with ENOENT for a missing path");
    RUN_TEST(test_fails_with_enotdir_when_a_file_is_used_as_a_directory,
             "fails with ENOTDIR when a file is used as a directory");
    RUN_TEST(test_stops_at_the_first_error, "stops at the first error and reports it (EACCES)");
    RUN_TEST(test_closes_every_directory_it_opens, "closes every directory it opens");
    return ladder_done();
}
