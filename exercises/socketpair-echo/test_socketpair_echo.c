#include "ladder.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "socketpair_echo.h"

#define BIG (256 * 1024)

static void sleep_ms(long ms) {
    struct timespec pause;
    pause.tv_sec = ms / 1000;
    pause.tv_nsec = (ms % 1000) * 1000 * 1000;
    nanosleep(&pause, NULL);
}

static unsigned char pattern(size_t i) {
    return (unsigned char)(i * 7 % 251);
}

static int send_all(int fd, const void *data, size_t len) {
    const char *p = data;
    while (len > 0) {
        ssize_t n = send(fd, p, len, MSG_NOSIGNAL);
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        p += n;
        len -= (size_t)n;
    }
    return 0;
}

/* Read from fd until end of file; at most size bytes are kept. Returns the
 * total, or -1. */
static ssize_t recv_all(int fd, char *buf, size_t size) {
    size_t total = 0;
    for (;;) {
        char sink[4096];
        char *dst = total < size ? buf + total : sink;
        size_t room = total < size ? size - total : sizeof sink;
        ssize_t n = recv(fd, dst, room, 0);
        if (n == 0) {
            return (ssize_t)total;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        total += (size_t)n;
    }
}

/* The descriptor number the next socket would get: the lowest free one. */
static int lowest_free_fd(void) {
    int fd = dup(0);
    if (fd != -1) {
        close(fd);
    }
    return fd;
}

/* SIGUSR1 interrupts the test process while echo_serve waits in recv().
 * Installed without SA_RESTART, so recv() fails with EINTR. */
static volatile sig_atomic_t interruptions;

static void on_usr1(int sig) {
    (void)sig;
    interruptions++;
}

/* In a child: wait until the parent sleeps in a system call (state S in
 * /proc/<pid>/stat), at most 5 seconds. */
static void wait_until_sleeping(pid_t pid) {
    char path[64];
    double deadline = ladder_now() + 5.0;
    snprintf(path, sizeof path, "/proc/%d/stat", (int)pid);
    while (ladder_now() < deadline) {
        char *stat = ladder_read_file(path, NULL);
        char *end = stat != NULL ? strrchr(stat, ')') : NULL;
        int sleeping = end != NULL && end[1] == ' ' && end[2] == 'S';
        free(stat);
        if (sleeping) {
            return;
        }
        sleep_ms(1);
    }
}

/* waitpid, retried when SIGUSR1 interrupts it. */
static pid_t reap(pid_t pid) {
    int status;
    pid_t r;
    do {
        r = waitpid(pid, &status, 0);
    } while (r == -1 && errno == EINTR);
    return r;
}

/* Returns result. If it is -1, first closes the test's own sockets a and
 * b, keeping errno, so that the failure is reported without a leaked
 * descriptor. */
static int closing_on_failure(int result, int a, int b) {
    if (result == -1) {
        int saved = errno;
        close(a);
        close(b);
        errno = saved;
    }
    return result;
}

/* ---------------------------------------------------------- echo_serve */

static void test_echoes_a_message_until_end_of_input(void) {
    int sv[2], still_open;
    char buf[64];
    ssize_t n;
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    send_all(sv[0], "hello, echo\n", 12);
    shutdown(sv[0], SHUT_WR); /* end of input */
    ASSERT_SYSCALL(closing_on_failure(echo_serve(sv[1]), sv[0], sv[1]));
    /* The caller owns fd: echo_serve must leave it open. */
    still_open = fcntl(sv[1], F_GETFD) != -1;
    close(sv[1]);
    n = recv_all(sv[0], buf, sizeof buf);
    close(sv[0]);
    ASSERT_TRUE(still_open);
    ASSERT_EQ_INT(12, n);
    ASSERT_EQ_MEM("hello, echo\n", 12, buf, 12);
}

static void test_echoes_binary_data(void) {
    const char data[] = {'A', 0, 'B', 0, 0, '\n', (char)0xff, 'C'};
    int sv[2];
    char buf[16];
    ssize_t n;
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    send_all(sv[0], data, sizeof data);
    shutdown(sv[0], SHUT_WR);
    ASSERT_SYSCALL(closing_on_failure(echo_serve(sv[1]), sv[0], sv[1]));
    close(sv[1]);
    n = recv_all(sv[0], buf, sizeof buf);
    close(sv[0]);
    ASSERT_EQ_INT(sizeof data, n);
    ASSERT_EQ_MEM(data, sizeof data, buf, sizeof data);
}

static void test_echoes_input_that_arrives_in_pieces(void) {
    int sv[2], status, r;
    char buf[64];
    ssize_t n;
    pid_t pid;
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    pid = fork();
    if (pid == 0) {
        /* The client: three pieces with pauses, then end of input. */
        close(sv[1]);
        send_all(sv[0], "one ", 4);
        sleep_ms(30);
        send_all(sv[0], "two ", 4);
        sleep_ms(30);
        send_all(sv[0], "three", 5);
        shutdown(sv[0], SHUT_WR);
        _exit(0);
    }
    r = pid > 0 ? echo_serve(sv[1]) : -1;
    close(sv[1]);
    n = recv_all(sv[0], buf, sizeof buf);
    close(sv[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, waitpid(pid, &status, 0));
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(13, n);
    ASSERT_EQ_MEM("one two three", 13, buf, 13);
}

static void test_keeps_serving_when_a_signal_interrupts_recv(void) {
    struct sigaction sa;
    int sv[2], r;
    char buf[64];
    ssize_t n;
    pid_t pid;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_usr1;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0; /* no SA_RESTART: recv() fails with EINTR */
    ASSERT_SYSCALL(sigaction(SIGUSR1, &sa, NULL));
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    pid = fork();
    if (pid == 0) {
        /* The client interrupts the waiting service, then sends. */
        close(sv[1]);
        wait_until_sleeping(getppid());
        kill(getppid(), SIGUSR1);
        sleep_ms(30);
        send_all(sv[0], "still here", 10);
        shutdown(sv[0], SHUT_WR);
        _exit(0);
    }
    r = pid > 0 ? echo_serve(sv[1]) : -1;
    close(sv[1]);
    n = recv_all(sv[0], buf, sizeof buf);
    close(sv[0]);
    ASSERT_SYSCALL(pid);
    ASSERT_EQ_INT(pid, reap(pid));
    ASSERT_TRUE(interruptions > 0);
    /* -1 here means echo_serve gave up when recv() failed with EINTR. */
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(10, n);
    ASSERT_EQ_MEM("still here", 10, buf, 10);
}

/* More data than the socket buffers hold: the service runs in one child,
 * another child sends, and the test reads the echo at the same time. */
static void test_echoes_256_kib(void) {
    int sv[2], status, i;
    char *buf = malloc(BIG + 1);
    unsigned char *data = malloc(BIG);
    pid_t server, writer;
    ssize_t n;
    for (i = 0; i < BIG; ++i) {
        data[i] = pattern((size_t)i);
    }
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    server = fork();
    if (server == 0) {
        close(sv[0]);
        _exit(echo_serve(sv[1]) == 0 ? 0 : 1);
    }
    close(sv[1]);
    writer = fork();
    if (writer == 0) {
        _exit(send_all(sv[0], data, BIG) == 0 && shutdown(sv[0], SHUT_WR) == 0 ? 0 : 1);
    }
    n = recv_all(sv[0], buf, BIG + 1);
    close(sv[0]);
    ASSERT_SYSCALL(server);
    ASSERT_SYSCALL(writer);
    ASSERT_EQ_INT(writer, waitpid(writer, &status, 0));
    ASSERT_EQ_INT(server, waitpid(server, &status, 0));
    ASSERT_TRUE(WIFEXITED(status));
    /* Exit status 1: echo_serve returned -1. */
    ASSERT_EQ_INT(0, WEXITSTATUS(status));
    ASSERT_EQ_INT(BIG, n);
    ASSERT_TRUE(memcmp(data, buf, BIG) == 0);
    free(buf);
    free(data);
}

static void test_fails_with_epipe_when_the_client_hangs_up(void) {
    int sv[2], r, err;
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    send_all(sv[0], "hello", 5);
    /* The client leaves without waiting for the echo. Sending to it now
     * raises SIGPIPE, unless send() is told not to with MSG_NOSIGNAL. */
    close(sv[0]);
    errno = 0;
    r = echo_serve(sv[1]);
    err = errno;
    close(sv[1]);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EPIPE, err);
}

static void test_fails_with_ebadf_for_a_closed_descriptor(void) {
    int sv[2];
    ASSERT_SYSCALL(socketpair(AF_UNIX, SOCK_STREAM, 0, sv));
    close(sv[0]);
    close(sv[1]);
    ASSERT_ERRNO(echo_serve(sv[1]), EBADF);
}

/* -------------------------------------------------- echo_through_child */

static void test_gets_the_echo_from_a_child(void) {
    char reply[64];
    int before = lowest_free_fd();
    ASSERT_EQ_INT(13, echo_through_child("hello, child\n", 13, reply, sizeof reply));
    ASSERT_EQ_MEM("hello, child\n", 13, reply, 13);
    /* The child was waited for: no children left. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
    /* Both sockets are closed in the parent. */
    ASSERT_EQ_INT(before, lowest_free_fd());
}

static void test_sends_an_empty_message(void) {
    char reply[16];
    ASSERT_EQ_INT(0, echo_through_child("", 0, reply, sizeof reply));
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_echoes_32_kib_through_a_child(void) {
    size_t size = 32 * 1024, i;
    char *msg = malloc(size), *reply = malloc(size);
    ssize_t n;
    for (i = 0; i < size; ++i) {
        msg[i] = (char)pattern(i);
    }
    n = echo_through_child(msg, size, reply, size);
    ASSERT_EQ_INT(size, n);
    ASSERT_TRUE(memcmp(msg, reply, size) == 0);
    free(msg);
    free(reply);
}

static void test_keeps_size_bytes_but_counts_the_whole_reply(void) {
    char reply[9] = "........";
    ASSERT_EQ_INT(20, echo_through_child("0123456789abcdefghij", 20, reply, 5));
    ASSERT_EQ_MEM("01234...", 8, reply, 8);
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_the_child_ends_with_underscore_exit(void) {
    char reply[16];
    pid_t me = getpid();
    ssize_t n;
    FILE *log;
    /* Text waiting in a stdio buffer when echo_through_child forks. The
     * child gets a copy of the buffer: exit() would write it out a second
     * time, _exit() throws the copy away. */
    ASSERT_NOT_NULL(log = fopen("log.txt", "w"));
    fputs("written once\n", log);
    n = echo_through_child("bye", 3, reply, sizeof reply);
    if (getpid() != me) {
        /* The child returned from echo_through_child into the test instead
         * of ending: leave a mark for the test process and stop. */
        ladder_write_file("child-returned.txt", "yes");
        _exit(0);
    }
    fclose(log);
    /* The child must end right after echo_serve(), never return. */
    ASSERT_FALSE(access("child-returned.txt", F_OK) == 0);
    ASSERT_EQ_INT(3, n);
    /* Twice means the child ended with exit() instead of _exit(). */
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static void test_fails_with_eagain_when_fork_fails(void) {
    struct rlimit old, limit;
    char reply[16];
    int before = lowest_free_fd(), r, err;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &old));
    limit = old;
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    errno = 0;
    r = (int)echo_through_child("lost", 4, reply, sizeof reply);
    err = errno;
    setrlimit(RLIMIT_NPROC, &old);
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_ERRNO(EAGAIN, err);
    /* The socket pair was closed again: no descriptor leaked. */
    ASSERT_EQ_INT(before, lowest_free_fd());
}

int main(void) {
    RUN_TEST(test_echoes_a_message_until_end_of_input,
             "echo_serve echoes a message, returns 0 at end of input, leaves fd open");
    RUN_TEST(test_echoes_binary_data, "echo_serve echoes binary data, including zero bytes");
    RUN_TEST(test_echoes_input_that_arrives_in_pieces,
             "echo_serve echoes input that arrives in several pieces");
    RUN_TEST(test_keeps_serving_when_a_signal_interrupts_recv,
             "echo_serve keeps serving when a signal interrupts recv() (EINTR)");
    RUN_TEST(test_echoes_256_kib, "echo_serve echoes 256 KiB, more than the socket buffers hold");
    RUN_TEST(test_fails_with_epipe_when_the_client_hangs_up,
             "echo_serve fails with EPIPE, instead of dying of SIGPIPE, when the client hangs up");
    RUN_TEST(test_fails_with_ebadf_for_a_closed_descriptor,
             "echo_serve fails with EBADF for a descriptor that is not open");
    RUN_TEST(test_gets_the_echo_from_a_child,
             "echo_through_child gets the echo from a child and waits for it");
    RUN_TEST(test_sends_an_empty_message, "echo_through_child handles an empty message");
    RUN_TEST(test_echoes_32_kib_through_a_child, "echo_through_child echoes 32 KiB");
    RUN_TEST(test_keeps_size_bytes_but_counts_the_whole_reply,
             "echo_through_child keeps size bytes of the reply but counts all of it");
    RUN_TEST(test_the_child_ends_with_underscore_exit,
             "echo_through_child's child ends with _exit() and never returns to the caller");
    RUN_TEST(test_fails_with_eagain_when_fork_fails,
             "echo_through_child fails with EAGAIN when fork fails, closing both sockets");
    return ladder_done();
}
