#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "redirect_stdout.h"

/* The tests keep their own copy of standard output, so they can report
 * results even if redirect_stdout forgets to restore it. */
static int guard = -1;
static struct stat original;

static void guard_stdout(void) {
    fflush(stdout);
    guard = dup(STDOUT_FILENO);
    fstat(STDOUT_FILENO, &original);
}

/* Is descriptor 1 the original standard output again? Either way, puts the
 * original back for the rest of the test. */
static int stdout_was_restored(void) {
    struct stat now;
    int same = fstat(STDOUT_FILENO, &now) == 0 && now.st_dev == original.st_dev &&
               now.st_ino == original.st_ino;
    fflush(stdout);
    if (!same) {
        dup2(guard, STDOUT_FILENO);
    }
    close(guard);
    guard = -1;
    return same;
}

/* How many descriptors are open. Comparing the lowest free descriptor is
 * not enough: a leaked copy that got a higher number would go unnoticed. */
static int open_descriptors(void) {
    int fd, count = 0;
    for (fd = 0; fd < 1024; ++fd) {
        if (fcntl(fd, F_GETFD) != -1) {
            ++count;
        }
    }
    return count;
}

/* ------------------------------------------------------------ callbacks */

static void write_arg(void *arg) {
    const char *text = arg;
    if (write(STDOUT_FILENO, text, strlen(text)) == -1) {
        perror("write");
    }
}

static void print_lines(void *arg) {
    (void)arg;
    printf("printed with printf: %d\n", 42);
    puts("and with puts");
    printf("no newline at the end"); /* still in stdout's buffer on return */
}

static void set_flag(void *arg) {
    *(int *)arg = 1;
}

static void print_inner(void *arg) {
    (void)arg;
    printf("inner\n");
}

/* The inner call's result and the errno right after it. */
struct inner_call {
    int result, err;
};

static void print_nested(void *arg) {
    struct inner_call *inner = arg;
    printf("outer 1\n");
    errno = 0;
    inner->result = redirect_stdout("inner.txt", print_inner, NULL);
    inner->err = errno;
    printf("outer 2\n");
}

static void run_a_child(void *arg) {
    int *status = arg;
    pid_t pid;
    fflush(stdout);
    pid = fork();
    if (pid == 0) {
        static const char text[] = "written by a child process\n";
        _exit(write(STDOUT_FILENO, text, sizeof text - 1) == -1);
    }
    if (pid > 0) {
        waitpid(pid, status, 0);
    }
}

/* ---------------------------------------------------------------- tests */

static void test_sends_write_output_to_the_file(void) {
    int result, err, restored;
    guard_stdout();
    errno = 0;
    result = redirect_stdout("out.txt", write_arg, "written with write()\n");
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err,
                         "redirect_stdout(\"out.txt\", write_arg, \"written with write()\\n\")");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("out.txt", "written with write()\n");
}

static void test_sends_printf_output_to_the_file(void) {
    int result, err, restored;
    guard_stdout();
    errno = 0;
    result = redirect_stdout("out.txt", print_lines, NULL);
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"out.txt\", print_lines, NULL)");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("out.txt", "printed with printf: 42\nand with puts\nno newline at the end");
}

static void test_keeps_earlier_buffered_output_out_of_the_file(void) {
    int result, err, restored;
    guard_stdout();
    printf("[printed before the redirection] "); /* buffered, not yet written */
    errno = 0;
    result = redirect_stdout("out.txt", write_arg, "only this\n");
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"out.txt\", write_arg, \"only this\\n\")");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("out.txt", "only this\n");
}

static void test_restores_standard_output_afterwards(void) {
    int result, err, restored;
    guard_stdout();
    errno = 0;
    result = redirect_stdout("out.txt", write_arg, "inside\n");
    err = errno;
    printf("[printed after the redirection]\n");
    fflush(stdout);
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"out.txt\", write_arg, \"inside\\n\")");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("out.txt", "inside\n");
}

static void test_replaces_the_old_contents_and_uses_mode_0644(void) {
    struct stat st;
    int result, err, restored;
    umask(0); /* no bits removed: the file gets exactly the mode open was given */
    ladder_write_file("old.txt", "old contents that are longer than the new ones\n");
    guard_stdout();
    errno = 0;
    result = redirect_stdout("old.txt", write_arg, "new\n");
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"old.txt\", write_arg, \"new\\n\")");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("old.txt", "new\n");

    guard_stdout();
    errno = 0;
    result = redirect_stdout("created.txt", write_arg, "x");
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"created.txt\", write_arg, \"x\")");
    ASSERT_TRUE(restored);
    ASSERT_SYSCALL(stat("created.txt", &st));
    ASSERT_EQ_OCT(0644, st.st_mode & 0777);
}

static void test_leaves_no_extra_descriptors_open(void) {
    int open_before, open_after, i, failures = 0, restored;
    guard_stdout();
    open_before = open_descriptors();
    for (i = 0; i < 3; ++i) {
        failures += redirect_stdout("out.txt", write_arg, "again\n") != 0;
    }
    open_after = open_descriptors();
    restored = stdout_was_restored();
    ASSERT_EQ_INT(0, failures);
    ASSERT_TRUE(restored);
    ASSERT_EQ_INT(open_before, open_after); /* both the file and the saved copy closed */
}

static void test_supports_nested_redirections(void) {
    int result, err, restored;
    struct inner_call inner = {-2, 0};
    guard_stdout();
    errno = 0;
    result = redirect_stdout("outer.txt", print_nested, &inner);
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"outer.txt\", print_nested, &inner)");
    ASSERT_SAVED_SYSCALL(inner.result, inner.err,
                         "redirect_stdout(\"inner.txt\", print_inner, NULL)");
    ASSERT_TRUE(restored);
    ASSERT_FILE_EQ("outer.txt", "outer 1\nouter 2\n");
    ASSERT_FILE_EQ("inner.txt", "inner\n");
}

static void test_child_processes_inherit_the_redirection(void) {
    int result, err, status = -1, restored;
    guard_stdout();
    errno = 0;
    result = redirect_stdout("out.txt", run_a_child, &status);
    err = errno;
    restored = stdout_was_restored();
    ASSERT_SAVED_SYSCALL(result, err, "redirect_stdout(\"out.txt\", run_a_child, &status)");
    ASSERT_TRUE(restored);
    ASSERT_TRUE(WIFEXITED(status) && WEXITSTATUS(status) == 0);
    ASSERT_FILE_EQ("out.txt", "written by a child process\n");
}

/* Hands back a result and errno saved earlier, for ASSERT_ERRNO. */
static long long result_and_errno(long long result, int err) {
    errno = err;
    return result;
}

static void test_fails_with_enoent_without_calling_the_callback(void) {
    int called = 0, result, saved, restored, open_before, open_after;
    guard_stdout();
    open_before = open_descriptors();
    errno = 0;
    result = redirect_stdout("no/such/dir/out.txt", set_flag, &called);
    saved = errno;
    open_after = open_descriptors();
    restored = stdout_was_restored();
    ASSERT_ERRNO(result_and_errno(result, saved), ENOENT);
    ASSERT_FALSE(called);
    ASSERT_TRUE(restored);
    ASSERT_EQ_INT(open_before, open_after);
}

int main(void) {
    RUN_TEST(test_sends_write_output_to_the_file,
             "sends what the callback write()s to descriptor 1 into the file");
    RUN_TEST(test_sends_printf_output_to_the_file,
             "sends what the callback printf()s into the file, buffered text included");
    RUN_TEST(test_keeps_earlier_buffered_output_out_of_the_file,
             "keeps text printf()ed before the call out of the file");
    RUN_TEST(test_restores_standard_output_afterwards,
             "restores the original standard output afterwards");
    RUN_TEST(test_replaces_the_old_contents_and_uses_mode_0644,
             "truncates an existing file and creates a new one with mode 0644");
    RUN_TEST(test_leaves_no_extra_descriptors_open, "leaves no extra descriptors open");
    RUN_TEST(test_supports_nested_redirections, "supports a redirection inside a redirection");
    RUN_TEST(test_child_processes_inherit_the_redirection,
             "output of a child process started by the callback goes to the file");
    RUN_TEST(test_fails_with_enoent_without_calling_the_callback,
             "fails with ENOENT for a missing directory, without calling the callback");
    return ladder_done();
}
