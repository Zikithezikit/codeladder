#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#include "list_directory.h"

/* Fill heap blocks of each small size with junk and free them, so memory
 * the code under test gets from malloc is not already zero: a missing
 * NULL at the end of the array then shows up as garbage instead of
 * passing by luck. */
static void dirty_the_heap(void) {
    void *blocks[32];
    size_t size;
    int i;
    for (size = 8; size <= 1024; size += 8) {
        for (i = 0; i < 32; ++i) {
            blocks[i] = malloc(size);
            if (blocks[i] != NULL) {
                memset(blocks[i], 0xA5, size);
            }
        }
        for (i = 0; i < 32; ++i) {
            free(blocks[i]);
        }
    }
}

static void test_lists_files_in_sorted_order(void) {
    char **names = NULL;
    dirty_the_heap();
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ladder_write_file("dir/b.txt", "b");
    ladder_write_file("dir/c.txt", "c");
    ladder_write_file("dir/a.txt", "a");
    ASSERT_EQ_INT(3, list_directory("dir", &names));
    ASSERT_NOT_NULL(names);
    ASSERT_EQ_STR("a.txt", names[0]);
    ASSERT_EQ_STR("b.txt", names[1]);
    ASSERT_EQ_STR("c.txt", names[2]);
    ASSERT_NULL(names[3]);
    free_names(names);
}

static void test_lists_an_empty_directory(void) {
    char **names = NULL;
    dirty_the_heap();
    ASSERT_SYSCALL(mkdir("empty", 0755));
    ASSERT_EQ_INT(0, list_directory("empty", &names));
    ASSERT_NOT_NULL(names);
    ASSERT_NULL(names[0]);
    free_names(names);
}

static void test_skips_dot_entries_but_keeps_hidden_files(void) {
    char **names = NULL;
    dirty_the_heap();
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ladder_write_file("dir/.hidden", "");
    ladder_write_file("dir/visible", "");
    ASSERT_EQ_INT(2, list_directory("dir", &names));
    ASSERT_EQ_STR(".hidden", names[0]);
    ASSERT_EQ_STR("visible", names[1]);
    ASSERT_NULL(names[2]);
    free_names(names);
}

static void test_lists_subdirectories_and_links_without_descending(void) {
    char **names = NULL;
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ASSERT_SYSCALL(mkdir("dir/sub", 0755));
    ladder_write_file("dir/sub/inner.txt", "not listed");
    ladder_write_file("dir/top.txt", "");
    ASSERT_SYSCALL(symlink("nowhere", "dir/link"));
    ASSERT_EQ_INT(3, list_directory("dir", &names));
    ASSERT_EQ_STR("link", names[0]);
    ASSERT_EQ_STR("sub", names[1]);
    ASSERT_EQ_STR("top.txt", names[2]);
    free_names(names);
}

static void test_sorts_by_byte_value(void) {
    char **names = NULL;
    ladder_write_file("apple", "");
    ladder_write_file("Zebra", "");
    ladder_write_file("9", "");
    ladder_write_file("10", "");
    ladder_write_file("_x", "");
    /* "." is the test's own (fresh, empty) working directory. */
    ASSERT_EQ_INT(5, list_directory(".", &names));
    ASSERT_EQ_STR("10", names[0]);
    ASSERT_EQ_STR("9", names[1]);
    ASSERT_EQ_STR("Zebra", names[2]);
    ASSERT_EQ_STR("_x", names[3]);
    ASSERT_EQ_STR("apple", names[4]);
    free_names(names);
}

static void test_lists_hundreds_of_entries(void) {
    char **names = NULL;
    char name[32];
    int i, n = 300;
    dirty_the_heap();
    ASSERT_SYSCALL(mkdir("big", 0755));
    /* Create them in a scrambled order: 7 and 300 share no factor. */
    for (i = 0; i < n; ++i) {
        snprintf(name, sizeof name, "big/entry-%03d", (i * 7) % n);
        ladder_write_file(name, "");
    }
    ASSERT_EQ_INT(n, list_directory("big", &names));
    for (i = 0; i < n; ++i) {
        snprintf(name, sizeof name, "entry-%03d", i);
        ASSERT_EQ_STR(name, names[i]);
    }
    ASSERT_NULL(names[n]);
    free_names(names);
}

static void test_free_names_accepts_null(void) {
    /* Like free(NULL): passes if it does not crash. */
    free_names(NULL);
}

/* What *names holds before a call that must fail: it must still hold it after. */
static char *untouched[] = {"untouched", NULL};

static void test_fails_with_enoent_for_a_missing_directory(void) {
    char **names = untouched;
    ASSERT_ERRNO(list_directory("missing", &names), ENOENT);
    ASSERT_TRUE(names == untouched);
}

static void test_fails_with_enotdir_for_a_regular_file(void) {
    char **names = untouched;
    ladder_write_file("plain.txt", "not a directory");
    ASSERT_ERRNO(list_directory("plain.txt", &names), ENOTDIR);
    ASSERT_TRUE(names == untouched);
}

static void test_names_stay_valid_after_more_directory_reads(void) {
    char **names = NULL;
    DIR *other;
    struct dirent *ent;
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ladder_write_file("dir/first.txt", "");
    ladder_write_file("dir/second.txt", "");
    ASSERT_SYSCALL(mkdir("other", 0755));
    ladder_write_file("other/XXXXXXXXXXXXXXXX", "");
    ladder_write_file("other/YYYYYYYYYYYYYYYY", "");
    ASSERT_EQ_INT(2, list_directory("dir", &names));
    /* Read another directory. If the names still point into the first
     * directory's (freed) readdir buffer, this overwrites them. */
    other = opendir("other");
    ASSERT_NOT_NULL(other);
    while ((ent = readdir(other)) != NULL) {
    }
    closedir(other);
    ASSERT_EQ_STR("first.txt", names[0]);
    ASSERT_EQ_STR("second.txt", names[1]);
    ASSERT_NULL(names[2]);
    free_names(names);
}

static void test_closes_the_directory_every_time(void) {
    struct rlimit old, low;
    char **names = NULL;
    int i, n = 0;
    ASSERT_SYSCALL(mkdir("dir", 0755));
    ladder_write_file("dir/one", "");
    /* With at most 32 descriptors, 100 calls that each leak one must fail. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NOFILE, &old));
    low = old;
    low.rlim_cur = 32;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NOFILE, &low));
    for (i = 0; i < 100; ++i) {
        n = list_directory("dir", &names);
        if (n != 1) {
            break;
        }
        free_names(names);
    }
    setrlimit(RLIMIT_NOFILE, &old);
    ASSERT_EQ_INT(1, n);
}

int main(void) {
    RUN_TEST(test_lists_files_in_sorted_order, "lists the files in a directory, sorted");
    RUN_TEST(test_lists_an_empty_directory, "lists an empty directory as zero names");
    RUN_TEST(test_skips_dot_entries_but_keeps_hidden_files,
             "skips . and .. but keeps hidden files");
    RUN_TEST(test_lists_subdirectories_and_links_without_descending,
             "lists subdirectories and links by name, without descending");
    RUN_TEST(test_sorts_by_byte_value, "sorts names by byte value, like strcmp");
    RUN_TEST(test_lists_hundreds_of_entries, "lists hundreds of entries");
    RUN_TEST(test_free_names_accepts_null, "free_names(NULL) does nothing");
    RUN_TEST(test_fails_with_enoent_for_a_missing_directory,
             "fails with ENOENT for a missing directory");
    RUN_TEST(test_fails_with_enotdir_for_a_regular_file, "fails with ENOTDIR for a regular file");
    RUN_TEST(test_names_stay_valid_after_more_directory_reads,
             "copies the names: they stay valid after the directory is closed");
    RUN_TEST(test_closes_the_directory_every_time, "closes the directory every time");
    return ladder_done();
}
