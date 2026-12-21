#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include "pipe_message.h"

/* Exit statuses the test readers use to report a mistake in the child. */
#define NOT_A_PIPE 90      /* fd is not the read end of a pipe */
#define WRITE_END_OPEN 91  /* the child still holds the write end of the pipe */
#define READ_FAILED 92

/* Number of open file descriptors in this process. */
static int count_open_fds(void) {
    DIR *d = opendir("/proc/self/fd");
    struct dirent *ent;
    int n = 0;
    if (d == NULL) {
        return -1;
    }
    while ((ent = readdir(d)) != NULL) {
        if (ent->d_name[0] != '.') {
            ++n;
        }
    }
    closedir(d);
    return n - 1; /* the directory stream's own descriptor */
}

/* Check that fd is the read end of a pipe and that no write end of the same
 * pipe is open in this process. A leftover write end is closed (so the read
 * loop below cannot hang) and reported. */
static int check_pipe(int fd) {
    struct stat st, other;
    int flags = fcntl(fd, F_GETFL);
    int i, result = 0;
    if (fstat(fd, &st) == -1 || !S_ISFIFO(st.st_mode) || flags == -1 ||
        (flags & O_ACCMODE) != O_RDONLY) {
        return NOT_A_PIPE;
    }
    for (i = 0; i < 1024; ++i) {
        if (i == fd || fstat(i, &other) == -1) {
            continue;
        }
        if (other.st_dev == st.st_dev && other.st_ino == st.st_ino &&
            (fcntl(i, F_GETFL) & O_ACCMODE) == O_WRONLY) {
            close(i);
            result = WRITE_END_OPEN;
        }
    }
    return result;
}

/* The reader most tests use: read until end of file and save what arrived
 * in the file "received". */
static int save_message(int fd) {
    char buf[4096];
    ssize_t n;
    int out, problem = check_pipe(fd);
    if (problem == NOT_A_PIPE) {
        return problem;
    }
    out = open("received", O_WRONLY | O_CREAT | O_TRUNC, 0644);
    if (out == -1) {
        return READ_FAILED;
    }
    while ((n = read(fd, buf, sizeof buf)) != 0) {
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return READ_FAILED;
        }
        if (write(out, buf, (size_t)n) != n) {
            return READ_FAILED;
        }
    }
    close(out);
    return problem;
}

static int read_then_exit_7(int fd) {
    int r = save_message(fd);
    return r != 0 ? r : 7;
}

/* A reader that hangs up at once, without reading anything. */
static int hang_up(int fd) {
    close(fd);
    return 3;
}

static int read_then_die(int fd) {
    if (save_message(fd) == 0) {
        signal(SIGTERM, SIG_DFL);
        raise(SIGTERM);
    }
    return 1;
}

/* Call send_to_child. If the child process comes back from send_to_child
 * instead of exiting, leave a mark and stop it here, so it does not go on
 * running the rest of the test. */
static int call_send(const char *msg, size_t len, int (*reader)(int)) {
    pid_t me = getpid();
    int r = send_to_child(msg, len, reader);
    if (getpid() != me) {
        ladder_write_file("child-returned", "");
        _exit(0);
    }
    return r;
}

static void test_delivers_a_short_message(void) {
    ASSERT_EQ_INT(0, call_send("hello through a pipe\n", 21, save_message));
    ASSERT_FILE_EQ("received", "hello through a pipe\n");
}

static void test_returns_the_exit_status_of_the_child(void) {
    ASSERT_EQ_INT(7, call_send("seven\n", 6, read_then_exit_7));
    ASSERT_FILE_EQ("received", "seven\n");
}

static void test_an_empty_message_is_just_end_of_file(void) {
    ASSERT_EQ_INT(0, call_send("", 0, save_message));
    ASSERT_FILE_EQ("received", "");
}

static void test_the_child_closes_its_copy_of_the_write_end(void) {
    /* The reader checks whether the pipe's write end is still open in the
     * child (the other tests report that as exit status 91). With it open,
     * read() can never return 0 (end of file). */
    int status = call_send("are we done yet?", 16, save_message);
    int child_still_had_the_write_end = status == WRITE_END_OPEN;
    int fd_given_to_reader_was_not_the_read_end = status == NOT_A_PIPE;
    ASSERT_FALSE(child_still_had_the_write_end);
    ASSERT_FALSE(fd_given_to_reader_was_not_the_read_end);
    ASSERT_EQ_INT(0, status);
    ASSERT_FILE_EQ("received", "are we done yet?");
}

static void test_delivers_a_message_larger_than_the_pipe_buffer(void) {
    size_t size = 256 * 1024 + 3, i, len = 0;
    char *data = malloc(size);
    char *got;
    for (i = 0; i < size; ++i) {
        data[i] = (char)(i % 251); /* includes zero bytes */
    }
    ASSERT_EQ_INT(0, call_send(data, size, save_message));
    got = ladder_read_file("received", &len);
    ASSERT_NOT_NULL(got);
    ASSERT_EQ_INT(size, len);
    ASSERT_TRUE(memcmp(data, got, size) == 0);
    free(got);
    free(data);
}

static void test_waits_for_the_child_which_ends_with__exit(void) {
    /* Unflushed stdio output, copied into the child by fork(). A child that
     * ends with exit() instead of _exit() writes it a second time. */
    FILE *pending = fopen("log.txt", "w");
    int status;
    ASSERT_NOT_NULL(pending);
    fputs("written once\n", pending);
    status = call_send("bye\n", 4, save_message);
    fclose(pending);
    ASSERT_EQ_INT(0, status);
    /* The child was reaped: there is no child left to wait for. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
    /* The child called _exit() and never came back from send_to_child. */
    ASSERT_ERRNO(access("child-returned", F_OK), ENOENT);
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_reports_a_child_killed_by_a_signal(void) {
    ASSERT_EQ_INT(128 + SIGTERM, call_send("last words\n", 11, read_then_die));
    ASSERT_FILE_EQ("received", "last words\n");
}

static void test_closes_both_ends_of_the_pipe_in_the_parent(void) {
    int before = count_open_fds();
    ASSERT_EQ_INT(0, call_send("tidy\n", 5, save_message));
    ASSERT_EQ_INT(before, count_open_fds());
}

/* Run send_to_child with no free file descriptor left, so pipe() fails. */
static int send_without_free_fds(void) {
    struct rlimit old, low;
    int lowest = dup(0), r, saved;
    close(lowest);
    getrlimit(RLIMIT_NOFILE, &old);
    low = old;
    low.rlim_cur = (rlim_t)lowest; /* every descriptor below this one is in use */
    setrlimit(RLIMIT_NOFILE, &low);
    errno = 0;
    r = call_send("never sent", 10, save_message);
    saved = errno;
    setrlimit(RLIMIT_NOFILE, &old);
    errno = saved;
    return r;
}

static void test_fails_with_emfile_when_no_descriptors_are_left(void) {
    ASSERT_ERRNO(send_without_free_fds(), EMFILE);
    /* No child was started. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_fails_with_epipe_when_the_child_stops_reading(void) {
    /* 4 MiB do not fit in any pipe (at most 1 MiB by default, with 64 KiB
     * pages), and the child closes the read end without reading: write()
     * must fail. With SIGPIPE ignored it fails with EPIPE instead of killing
     * this process. */
    size_t size = 4 * 1024 * 1024;
    char *data = calloc(size, 1);
    int before = count_open_fds(), r, err;
    ASSERT_NOT_NULL(data);
    signal(SIGPIPE, SIG_IGN);
    errno = 0;
    r = call_send(data, size, hang_up);
    err = errno;
    free(data);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EPIPE, err);
    /* The child was still waited for. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
    /* The write end was closed. */
    ASSERT_EQ_INT(before, count_open_fds());
}

static void test_fails_with_eagain_when_fork_fails(void) {
    struct rlimit old, limit;
    int before = count_open_fds(), r, err;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &old));
    limit = old;
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    errno = 0;
    r = call_send("never sent", 10, save_message);
    err = errno;
    setrlimit(RLIMIT_NPROC, &old);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EAGAIN, err);
    /* Both ends of the pipe were closed again. */
    ASSERT_EQ_INT(before, count_open_fds());
}

int main(void) {
    RUN_TEST(test_delivers_a_short_message, "delivers a short message to the child");
    RUN_TEST(test_returns_the_exit_status_of_the_child, "returns the child's exit status");
    RUN_TEST(test_an_empty_message_is_just_end_of_file,
             "an empty message reaches the child as end of file");
    RUN_TEST(test_the_child_closes_its_copy_of_the_write_end,
             "the child closes its copy of the write end");
    RUN_TEST(test_delivers_a_message_larger_than_the_pipe_buffer,
             "delivers a 256 KiB message, larger than the pipe buffer");
    RUN_TEST(test_waits_for_the_child_which_ends_with__exit,
             "waits for the child, which ends with _exit() and never returns");
    RUN_TEST(test_reports_a_child_killed_by_a_signal,
             "returns 128 + the signal number when the child is killed");
    RUN_TEST(test_closes_both_ends_of_the_pipe_in_the_parent,
             "closes both ends of the pipe in the parent");
    RUN_TEST(test_fails_with_emfile_when_no_descriptors_are_left,
             "fails with EMFILE when no file descriptors are left");
    RUN_TEST(test_fails_with_eagain_when_fork_fails,
             "fails with EAGAIN when fork() fails, and closes both ends of the pipe");
    RUN_TEST(test_fails_with_epipe_when_the_child_stops_reading,
             "fails with EPIPE when the child stops reading, and still waits for it");
    return ladder_done();
}
