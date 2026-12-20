#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "named_pipe.h"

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

/* Start a child that sends msg with fifo_send and exits with 0 on success. */
static pid_t start_sender(const char *path, const char *msg, size_t len) {
    pid_t pid = fork();
    if (pid == 0) {
        _exit(fifo_send(path, msg, len) == 0 ? 0 : 1);
    }
    return pid;
}

/* Start a child that writes msg into the FIFO with plain open and write. */
static pid_t start_plain_writer(const char *path, const char *msg) {
    pid_t pid = fork();
    if (pid == 0) {
        int fd = open(path, O_WRONLY); /* waits for a reader */
        size_t len = strlen(msg);
        signal(SIGPIPE, SIG_IGN);
        if (fd == -1 || write(fd, msg, len) != (ssize_t)len) {
            _exit(1);
        }
        _exit(0);
    }
    return pid;
}

static void sleep_ms(long ms) {
    struct timespec t = {ms / 1000, (ms % 1000) * 1000000L};
    while (nanosleep(&t, &t) == -1 && errno == EINTR) {
    }
}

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

/* Wait for a child started above. If our side of the conversation failed,
 * the child may still be waiting in open(), so stop it first. Returns the
 * child's exit status, or -1 if it had to be stopped. */
static int finish_child(pid_t pid, int our_side_ok) {
    int status;
    if (!our_side_ok) {
        kill(pid, SIGKILL);
    }
    waitpid(pid, &status, 0);
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

static void test_make_fifo_creates_a_fifo_with_permissions_0600(void) {
    struct stat st;
    umask(022);
    ASSERT_SYSCALL(make_fifo("chat"));
    ASSERT_SYSCALL(stat("chat", &st));
    ASSERT_TRUE(S_ISFIFO(st.st_mode));
    ASSERT_EQ_OCT(0600, st.st_mode & 0777);
}

static void test_make_fifo_accepts_an_existing_fifo(void) {
    struct stat st;
    ASSERT_SYSCALL(mkfifo("chat", 0644));
    ASSERT_SYSCALL(make_fifo("chat"));
    ASSERT_SYSCALL(stat("chat", &st));
    ASSERT_TRUE(S_ISFIFO(st.st_mode));
    /* A symbolic link to a FIFO leads to a FIFO too: stat follows it. */
    ASSERT_SYSCALL(symlink("chat", "link"));
    ASSERT_SYSCALL(make_fifo("link"));
}

static void test_make_fifo_fails_with_eexist_on_a_regular_file(void) {
    struct stat st;
    ladder_write_file("notes.txt", "keep me\n");
    ASSERT_ERRNO(make_fifo("notes.txt"), EEXIST);
    ASSERT_FILE_EQ("notes.txt", "keep me\n");
    /* A directory is not a FIFO either. */
    ASSERT_SYSCALL(mkdir("box", 0700));
    ASSERT_ERRNO(make_fifo("box"), EEXIST);
    ASSERT_SYSCALL(stat("box", &st));
    ASSERT_TRUE(S_ISDIR(st.st_mode));
}

static void test_make_fifo_fails_with_enoent_without_the_directory(void) {
    ASSERT_ERRNO(make_fifo("no/such/dir/chat"), ENOENT);
}

static void test_fifo_send_writes_to_a_waiting_reader_and_closes(void) {
    char buf[64];
    size_t total = 0;
    ssize_t n;
    int reader, err;
    ASSERT_SYSCALL(mkfifo("chat", 0600));
    /* A reader that does not block, so the whole test fits in one process. */
    ASSERT_SYSCALL(reader = open("chat", O_RDONLY | O_NONBLOCK));
    errno = 0;
    n = fifo_send("chat", "ping\n", 5);
    err = errno;
    if (n == -1) {
        close(reader);
    }
    ASSERT_SAVED_SYSCALL(n, err, "fifo_send(\"chat\", \"ping\\n\", 5)");
    /* read() returns 0 only after every writer closed the FIFO. If the
     * writer is still open, this non-blocking read fails with EAGAIN. */
    while ((n = read(reader, buf + total, sizeof buf - total)) > 0) {
        total += (size_t)n;
    }
    close(reader);
    ASSERT_EQ_INT(0, n);
    ASSERT_EQ_MEM("ping\n", 5, buf, total);
}

static void test_fifo_receive_reads_from_another_process(void) {
    char buf[64];
    ssize_t n;
    pid_t writer;
    int writer_status, before, err;
    ASSERT_SYSCALL(mkfifo("chat", 0600));
    before = count_open_fds();
    writer = start_plain_writer("chat", "hello from the other side\n");
    errno = 0;
    n = fifo_receive("chat", buf, sizeof buf);
    err = errno;
    writer_status = finish_child(writer, n != -1);
    ASSERT_SAVED_SYSCALL(n, err, "fifo_receive(\"chat\", buf, sizeof buf)");
    ASSERT_EQ_MEM("hello from the other side\n", 26, buf, n);
    ASSERT_EQ_INT(0, writer_status);
    /* fifo_receive closed the FIFO again. */
    ASSERT_EQ_INT(before, count_open_fds());
}

static void test_fifo_send_waits_for_a_reader(void) {
    char buf[16];
    size_t total = 0;
    ssize_t n = 0;
    int reader, status = -1, waited;
    int returned_before_any_reader_opened_the_fifo = 0;
    pid_t sender;
    ASSERT_SYSCALL(mkfifo("chat", 0600));
    sender = start_sender("chat", "patience", 8);
    /* Nobody has the FIFO open for reading, so fifo_send must still be
     * waiting in open(). */
    for (waited = 0; waited < 100; waited += 5) {
        if (waitpid(sender, &status, WNOHANG) == sender) {
            returned_before_any_reader_opened_the_fifo = 1;
            break;
        }
        sleep_ms(5);
    }
    if (returned_before_any_reader_opened_the_fifo) {
        int fifo_send_failed = !WIFEXITED(status) || WEXITSTATUS(status) != 0;
        ASSERT_FALSE(fifo_send_failed);
    }
    ASSERT_FALSE(returned_before_any_reader_opened_the_fifo);
    /* Now open the reading side (without blocking, so this test cannot
     * hang) and collect the message until end of file. */
    ASSERT_SYSCALL(reader = open("chat", O_RDONLY | O_NONBLOCK));
    for (waited = 0; waited < 5000 && total < sizeof buf; waited += 5) {
        n = read(reader, buf + total, sizeof buf - total);
        if (n == 0) {
            break;
        }
        if (n > 0) {
            total += (size_t)n;
        } else {
            sleep_ms(5);
        }
    }
    close(reader);
    ASSERT_EQ_INT(0, finish_child(sender, n == 0));
    ASSERT_EQ_MEM("patience", 8, buf, total);
}

static void test_send_and_receive_work_together_either_side_creates(void) {
    char buf[64];
    ssize_t n;
    int fifo_send_status, err;
    pid_t sender = start_sender("chat", "who made the fifo?", 18);
    errno = 0;
    n = fifo_receive("chat", buf, sizeof buf);
    err = errno;
    fifo_send_status = finish_child(sender, n != -1);
    ASSERT_SAVED_SYSCALL(n, err, "fifo_receive(\"chat\", buf, sizeof buf)");
    ASSERT_EQ_MEM("who made the fifo?", 18, buf, n);
    ASSERT_EQ_INT(0, fifo_send_status);
}

static void test_moves_a_message_larger_than_the_pipe_buffer(void) {
    size_t size = 200 * 1000, i;
    char *data = malloc(size), *buf = malloc(size + 16);
    ssize_t n;
    pid_t sender;
    int fifo_send_status;
    for (i = 0; i < size; ++i) {
        data[i] = (char)(i % 253); /* includes zero bytes */
    }
    sender = start_sender("big", data, size);
    n = fifo_receive("big", buf, size + 16);
    fifo_send_status = finish_child(sender, n != -1);
    ASSERT_EQ_INT(size, n);
    ASSERT_TRUE(memcmp(data, buf, size) == 0);
    ASSERT_EQ_INT(0, fifo_send_status);
    free(buf);
    free(data);
}

static void test_fifo_receive_returns_0_for_an_empty_message(void) {
    char buf[16];
    ssize_t n;
    int fifo_send_status;
    pid_t sender = start_sender("chat", "", 0);
    n = fifo_receive("chat", buf, sizeof buf);
    fifo_send_status = finish_child(sender, n != -1);
    ASSERT_EQ_INT(0, n);
    ASSERT_EQ_INT(0, fifo_send_status);
}

static void test_fifo_receive_stops_when_buf_is_full(void) {
    char buf[8];
    ssize_t n;
    pid_t writer;
    ASSERT_SYSCALL(mkfifo("chat", 0600));
    memset(buf, '#', sizeof buf);
    writer = start_plain_writer("chat", "0123456789");
    n = fifo_receive("chat", buf, 4);
    finish_child(writer, n != -1);
    ASSERT_EQ_INT(4, n);
    ASSERT_EQ_MEM("0123####", 8, buf, 8);
}

static void test_fifo_send_refuses_a_regular_file(void) {
    ladder_write_file("notes.txt", "keep me\n");
    ASSERT_ERRNO(fifo_send("notes.txt", "overwritten!", 12), EEXIST);
    ASSERT_FILE_EQ("notes.txt", "keep me\n");
}

int main(void) {
    RUN_TEST(test_make_fifo_creates_a_fifo_with_permissions_0600,
             "make_fifo creates a FIFO with permissions 0600");
    RUN_TEST(test_make_fifo_accepts_an_existing_fifo, "make_fifo accepts an existing FIFO");
    RUN_TEST(test_make_fifo_fails_with_eexist_on_a_regular_file,
             "make_fifo fails with EEXIST when a regular file is in the way");
    RUN_TEST(test_make_fifo_fails_with_enoent_without_the_directory,
             "make_fifo fails with ENOENT when the directory is missing");
    RUN_TEST(test_fifo_send_writes_to_a_waiting_reader_and_closes,
             "fifo_send writes to a waiting reader, then closes the FIFO");
    RUN_TEST(test_fifo_receive_reads_from_another_process,
             "fifo_receive reads a message from another process");
    RUN_TEST(test_fifo_send_waits_for_a_reader,
             "fifo_send waits until a reader opens the FIFO");
    RUN_TEST(test_send_and_receive_work_together_either_side_creates,
             "fifo_send and fifo_receive work together, whichever creates the FIFO");
    RUN_TEST(test_moves_a_message_larger_than_the_pipe_buffer,
             "moves 200 KB, more than the pipe buffer holds");
    RUN_TEST(test_fifo_receive_returns_0_for_an_empty_message,
             "fifo_receive returns 0 for an empty message");
    RUN_TEST(test_fifo_receive_stops_when_buf_is_full,
             "fifo_receive stops reading when buf is full");
    RUN_TEST(test_fifo_send_refuses_a_regular_file,
             "fifo_send fails with EEXIST instead of writing into a regular file");
    return ladder_done();
}
