/*
 * ladder.h - the CodeLadder test harness for Linux API exercises.
 *
 * One header, no dependencies beyond libc. Works with gcc, clang and tcc
 * on any Linux (x86_64, aarch64, riscv64).
 *
 * Each test runs in its own forked process, inside a fresh temporary
 * directory that is its working directory, so a crash, a hang or a stray
 * file in one test cannot affect the others. After each test the harness
 * also checks two classic Linux API mistakes and reports them as warnings:
 * file descriptors left open, and child processes left unreaped.
 *
 * Writing tests:
 *
 *     #include "ladder.h"
 *     #include "copy_file.h"
 *
 *     static void test_copies_small_file(void) {
 *         ladder_write_file("in.txt", "hello\n");
 *         ASSERT_SYSCALL(copy_file("in.txt", "out.txt"));
 *         ASSERT_FILE_EQ("out.txt", "hello\n");
 *     }
 *
 *     int main(void) {
 *         RUN_TEST(test_copies_small_file, "copies a small file");
 *         return ladder_done();
 *     }
 *
 * Output: human-readable by default. With the environment variable
 * LADDER_FORMAT=machine (the website sets it) every event is one line,
 * fields separated by the ASCII unit separator 0x1F (shown here as |):
 *
 *   @@LADDER|START|<id>|<description>
 *   @@LADDER|PASS|<id>
 *   @@LADDER|FAIL|<id>|<line>|<kind>|<expr>|<expected>|<actual>
 *   @@LADDER|CRASH|<id>|<signal number>|<signal name>
 *   @@LADDER|TIMEOUT|<id>|<seconds>
 *   @@LADDER|WARN|<id>|fd-leak|<fd> -> <target>
 *   @@LADDER|WARN|<id>|zombie|<pid>
 *   @@LADDER|WARN|<id>|child-running|<pid>
 *   @@LADDER|DONE|<passed>|<failed>
 *
 * A record may start mid-line when the code under test printed text
 * without a trailing newline: readers should look for "@@LADDER" anywhere
 * in a line. <kind> is one of int, bool, str, null, notnull, mem,
 * syscall, errno, file. Strings in <expected>/<actual> are C-escaped and
 * quoted; NULL is printed as NULL.
 *
 * Environment: LADDER_TIMEOUT (seconds per test, default 5),
 * LADDER_ONLY (run just the test with this id).
 */
#ifndef LADDER_H
#define LADDER_H

#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define LADDER_US "\x1f"

/* Helpers are static so the header can be included once per program;
 * "unused" keeps -Wall quiet about the ones a test file does not call. */
#define LADDER_FN static __attribute__((unused))

/* ------------------------------------------------------------------ state */

static int ladder_machine = -1;      /* -1: not decided yet */
static int ladder_passed = 0;
static int ladder_failed = 0;
static int ladder_failed_here = 0;   /* in the child: did this test fail? */
static const char *ladder_id = "";
static char ladder_root[4096];       /* directory the tests were started in */

LADDER_FN int ladder_is_machine(void) {
    if (ladder_machine < 0) {
        const char *f = getenv("LADDER_FORMAT");
        ladder_machine = f != NULL && strcmp(f, "machine") == 0;
    }
    return ladder_machine;
}

/* --------------------------------------------------------------- helpers */

/* Name of an errno value, e.g. "ENOENT", for messages. */
LADDER_FN const char *ladder_errno_name(int e) {
    switch (e) {
    case 0: return "0";
    case EPERM: return "EPERM";
    case ENOENT: return "ENOENT";
    case ESRCH: return "ESRCH";
    case EINTR: return "EINTR";
    case EIO: return "EIO";
    case ENXIO: return "ENXIO";
    case E2BIG: return "E2BIG";
    case ENOEXEC: return "ENOEXEC";
    case EBADF: return "EBADF";
    case ECHILD: return "ECHILD";
    case EAGAIN: return "EAGAIN";
    case ENOMEM: return "ENOMEM";
    case EACCES: return "EACCES";
    case EFAULT: return "EFAULT";
    case EBUSY: return "EBUSY";
    case EEXIST: return "EEXIST";
    case EXDEV: return "EXDEV";
    case ENOTDIR: return "ENOTDIR";
    case EISDIR: return "EISDIR";
    case EINVAL: return "EINVAL";
    case ENFILE: return "ENFILE";
    case EMFILE: return "EMFILE";
    case ENOTTY: return "ENOTTY";
    case EFBIG: return "EFBIG";
    case ENOSPC: return "ENOSPC";
    case ESPIPE: return "ESPIPE";
    case EROFS: return "EROFS";
    case EMLINK: return "EMLINK";
    case EPIPE: return "EPIPE";
    case ERANGE: return "ERANGE";
    case ENAMETOOLONG: return "ENAMETOOLONG";
    case ENOSYS: return "ENOSYS";
    case ENOTEMPTY: return "ENOTEMPTY";
    case ELOOP: return "ELOOP";
    case ENOTSOCK: return "ENOTSOCK";
    case EADDRINUSE: return "EADDRINUSE";
    case ECONNREFUSED: return "ECONNREFUSED";
    case ECONNRESET: return "ECONNRESET";
    case ENOTCONN: return "ENOTCONN";
    case ETIMEDOUT: return "ETIMEDOUT";
    default: return "E?";
    }
}

LADDER_FN const char *ladder_signal_name(int sig) {
    switch (sig) {
    case SIGHUP: return "SIGHUP";
    case SIGINT: return "SIGINT";
    case SIGQUIT: return "SIGQUIT";
    case SIGILL: return "SIGILL";
    case SIGTRAP: return "SIGTRAP";
    case SIGABRT: return "SIGABRT";
    case SIGBUS: return "SIGBUS";
    case SIGFPE: return "SIGFPE";
    case SIGKILL: return "SIGKILL";
    case SIGUSR1: return "SIGUSR1";
    case SIGSEGV: return "SIGSEGV";
    case SIGUSR2: return "SIGUSR2";
    case SIGPIPE: return "SIGPIPE";
    case SIGALRM: return "SIGALRM";
    case SIGTERM: return "SIGTERM";
    case SIGCHLD: return "SIGCHLD";
    case SIGSYS: return "SIGSYS";
    default: return "SIG?";
    }
}

LADDER_FN void ladder_put_escaped(FILE *out, const char *s, size_t len) {
    size_t i;
    fputc('"', out);
    for (i = 0; i < len; ++i) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
        case '\n': fputs("\\n", out); break;
        case '\t': fputs("\\t", out); break;
        case '\r': fputs("\\r", out); break;
        case '\\': fputs("\\\\", out); break;
        case '"': fputs("\\\"", out); break;
        default:
            if (c < 0x20 || c == 0x7f) {
                fprintf(out, "\\x%02x", c);
            } else {
                fputc(c, out);
            }
        }
    }
    fputc('"', out);
}

LADDER_FN void ladder_put_str(FILE *out, const char *s) {
    if (s == NULL) {
        fputs("NULL", out);
    } else {
        ladder_put_escaped(out, s, strlen(s));
    }
}

/* Plain text field: newlines and separators become spaces. */
LADDER_FN void ladder_put_field(FILE *out, const char *s) {
    for (; *s != '\0'; ++s) {
        fputc(*s == '\n' || *s == 0x1f ? ' ' : *s, out);
    }
}

/* Write a whole file (creating or truncating it). Aborts the test on error. */
LADDER_FN void ladder_write_file(const char *path, const char *contents) {
    FILE *f = fopen(path, "w");
    if (f == NULL) {
        fprintf(stderr, "ladder: cannot create %s: %s\n", path, strerror(errno));
        _exit(3);
    }
    fputs(contents, f);
    fclose(f);
}

/* Read a whole file into a malloc'd, NUL-terminated buffer, or NULL. */
LADDER_FN char *ladder_read_file(const char *path, size_t *len_out) {
    FILE *f = fopen(path, "rb");
    char *buf = NULL;
    size_t len = 0, cap = 0, n;
    if (f == NULL) {
        return NULL;
    }
    for (;;) {
        if (len + 4096 + 1 > cap) {
            cap = cap ? cap * 2 : 8192;
            buf = (char *)realloc(buf, cap);
        }
        n = fread(buf + len, 1, cap - len - 1, f);
        len += n;
        if (n == 0) {
            break;
        }
    }
    fclose(f);
    buf[len] = '\0';
    if (len_out != NULL) {
        *len_out = len;
    }
    return buf;
}

/* ------------------------------------------------------------- reporting */

LADDER_FN void ladder_fail_begin(int line, const char *kind, const char *expr) {
    ladder_failed_here = 1;
    if (ladder_is_machine()) {
        printf("@@LADDER" LADDER_US "FAIL" LADDER_US "%s" LADDER_US "%d" LADDER_US "%s" LADDER_US,
               ladder_id, line, kind);
        ladder_put_field(stdout, expr);
        fputs(LADDER_US, stdout);
    } else {
        printf("    line %d: %s\n", line, expr);
    }
}

LADDER_FN void ladder_fail_end(void) {
    if (ladder_is_machine()) {
        putchar('\n');
    }
    fflush(stdout);
}

LADDER_FN void ladder_report_int(int line, const char *expr, long long expected, long long actual) {
    ladder_fail_begin(line, "int", expr);
    if (ladder_is_machine()) {
        printf("%lld" LADDER_US "%lld", expected, actual);
    } else {
        printf("      expected: %lld\n      actual:   %lld\n", expected, actual);
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_bool(int line, const char *expr, int expected) {
    ladder_fail_begin(line, "bool", expr);
    if (ladder_is_machine()) {
        printf("%s" LADDER_US "%s", expected ? "true" : "false", expected ? "false" : "true");
    } else {
        printf("      expected it to be %s\n", expected ? "true" : "false");
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_str(int line, const char *expr, const char *expected, const char *actual) {
    ladder_fail_begin(line, "str", expr);
    if (ladder_is_machine()) {
        ladder_put_str(stdout, expected);
        fputs(LADDER_US, stdout);
        ladder_put_str(stdout, actual);
    } else {
        fputs("      expected: ", stdout);
        ladder_put_str(stdout, expected);
        fputs("\n      actual:   ", stdout);
        ladder_put_str(stdout, actual);
        putchar('\n');
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_mem(int line, const char *expr, const char *kind, const char *expected,
                              size_t expected_len, const char *actual, size_t actual_len) {
    ladder_fail_begin(line, kind, expr);
    if (ladder_is_machine()) {
        ladder_put_escaped(stdout, expected, expected_len);
        fputs(LADDER_US, stdout);
        if (actual == NULL) {
            fputs("NULL", stdout);
        } else {
            ladder_put_escaped(stdout, actual, actual_len);
        }
    } else {
        fputs("      expected: ", stdout);
        ladder_put_escaped(stdout, expected, expected_len);
        fputs("\n      actual:   ", stdout);
        if (actual == NULL) {
            fputs("(file missing)", stdout);
        } else {
            ladder_put_escaped(stdout, actual, actual_len);
        }
        putchar('\n');
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_null(int line, const char *expr, int expected_null) {
    ladder_fail_begin(line, expected_null ? "null" : "notnull", expr);
    if (ladder_is_machine()) {
        printf("%s" LADDER_US "%s", expected_null ? "NULL" : "not NULL",
               expected_null ? "not NULL" : "NULL");
    } else {
        printf("      expected %s\n", expected_null ? "NULL" : "a non-NULL pointer");
    }
    ladder_fail_end();
}

/* A call that should have succeeded returned -1. */
LADDER_FN void ladder_report_syscall(int line, const char *expr, int err) {
    ladder_fail_begin(line, "syscall", expr);
    if (ladder_is_machine()) {
        printf("success" LADDER_US "-1 %s", ladder_errno_name(err));
    } else {
        printf("      returned -1, errno = %s (%s)\n", ladder_errno_name(err), strerror(err));
    }
    ladder_fail_end();
}

/* A call that should have failed with a given errno did something else. */
LADDER_FN void ladder_report_errno(int line, const char *expr, int expected_err, long long ret,
                                int actual_err) {
    ladder_fail_begin(line, "errno", expr);
    if (ladder_is_machine()) {
        printf("-1 %s" LADDER_US, ladder_errno_name(expected_err));
        if (ret == -1) {
            printf("-1 %s", ladder_errno_name(actual_err));
        } else {
            printf("%lld", ret);
        }
    } else {
        printf("      expected: -1 with errno = %s\n", ladder_errno_name(expected_err));
        if (ret == -1) {
            printf("      actual:   -1 with errno = %s\n", ladder_errno_name(actual_err));
        } else {
            printf("      actual:   %lld (no error)\n", ret);
        }
    }
    ladder_fail_end();
}

/* ------------------------------------------------------------ assertions */
/* Each assertion ends the current test when it fails. */

#define ASSERT_EQ_INT(expected, actual)                                             \
    do {                                                                            \
        long long ladder_e_ = (long long)(expected);                                \
        long long ladder_a_ = (long long)(actual);                                  \
        if (ladder_e_ != ladder_a_) {                                               \
            ladder_report_int(__LINE__, #actual, ladder_e_, ladder_a_);             \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_TRUE(cond)                                                           \
    do {                                                                            \
        if (!(cond)) {                                                              \
            ladder_report_bool(__LINE__, #cond, 1);                                 \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_FALSE(cond)                                                          \
    do {                                                                            \
        if (cond) {                                                                 \
            ladder_report_bool(__LINE__, #cond, 0);                                 \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_EQ_STR(expected, actual)                                             \
    do {                                                                            \
        const char *ladder_e_ = (expected);                                         \
        const char *ladder_a_ = (actual);                                           \
        if (ladder_e_ == NULL || ladder_a_ == NULL ? ladder_e_ != ladder_a_         \
                                                   : strcmp(ladder_e_, ladder_a_)) { \
            ladder_report_str(__LINE__, #actual, ladder_e_, ladder_a_);             \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_EQ_MEM(expected, expected_len, actual, actual_len)                   \
    do {                                                                            \
        const char *ladder_e_ = (const char *)(expected);                           \
        const char *ladder_a_ = (const char *)(actual);                             \
        size_t ladder_el_ = (size_t)(expected_len);                                 \
        size_t ladder_al_ = (size_t)(actual_len);                                   \
        if (ladder_el_ != ladder_al_ || memcmp(ladder_e_, ladder_a_, ladder_el_)) { \
            ladder_report_mem(__LINE__, #actual, "mem", ladder_e_, ladder_el_,      \
                              ladder_a_, ladder_al_);                               \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_NULL(actual)                                                         \
    do {                                                                            \
        if ((actual) != NULL) {                                                     \
            ladder_report_null(__LINE__, #actual, 1);                               \
            return;                                                                 \
        }                                                                           \
    } while (0)

#define ASSERT_NOT_NULL(actual)                                                     \
    do {                                                                            \
        if ((actual) == NULL) {                                                     \
            ladder_report_null(__LINE__, #actual, 0);                               \
            return;                                                                 \
        }                                                                           \
    } while (0)

/* The call must not return -1. */
#define ASSERT_SYSCALL(call)                                                        \
    do {                                                                            \
        errno = 0;                                                                  \
        if ((long long)(call) == -1) {                                              \
            ladder_report_syscall(__LINE__, #call, errno);                          \
            return;                                                                 \
        }                                                                           \
    } while (0)

/* The call must return -1 and set errno to err. */
#define ASSERT_ERRNO(call, err)                                                     \
    do {                                                                            \
        long long ladder_r_;                                                        \
        errno = 0;                                                                  \
        ladder_r_ = (long long)(call);                                              \
        if (ladder_r_ != -1 || errno != (err)) {                                    \
            ladder_report_errno(__LINE__, #call, (err), ladder_r_, errno);          \
            return;                                                                 \
        }                                                                           \
    } while (0)

/* The file at path must exist and hold exactly the given string. */
#define ASSERT_FILE_EQ(path, expected)                                              \
    do {                                                                            \
        size_t ladder_len_ = 0;                                                     \
        const char *ladder_e_ = (expected);                                         \
        char *ladder_c_ = ladder_read_file((path), &ladder_len_);                   \
        if (ladder_c_ == NULL || ladder_len_ != strlen(ladder_e_) ||                \
            memcmp(ladder_c_, ladder_e_, ladder_len_)) {                            \
            ladder_report_mem(__LINE__, "contents of " #path, "file", ladder_e_,    \
                              strlen(ladder_e_), ladder_c_, ladder_len_);           \
            free(ladder_c_);                                                        \
            return;                                                                 \
        }                                                                           \
        free(ladder_c_);                                                            \
    } while (0)

/* ----------------------------------------------- leak and zombie checks */

/* Bitmap of open descriptors (fds 0..1023) via /proc/self/fd. */
LADDER_FN void ladder_open_fds(unsigned char *bits) {
    DIR *d;
    struct dirent *ent;
    int self;
    memset(bits, 0, 128);
    d = opendir("/proc/self/fd");
    if (d == NULL) {
        return;
    }
    self = dirfd(d);
    while ((ent = readdir(d)) != NULL) {
        int fd;
        if (ent->d_name[0] < '0' || ent->d_name[0] > '9') {
            continue;
        }
        fd = atoi(ent->d_name);
        if (fd != self && fd >= 0 && fd < 1024) {
            bits[fd / 8] |= (unsigned char)(1u << (fd % 8));
        }
    }
    closedir(d);
}

LADDER_FN void ladder_warn(const char *what, const char *detail) {
    if (ladder_is_machine()) {
        printf("@@LADDER" LADDER_US "WARN" LADDER_US "%s" LADDER_US "%s" LADDER_US, ladder_id,
               what);
        ladder_put_field(stdout, detail);
        putchar('\n');
    } else if (strcmp(what, "fd-leak") == 0) {
        printf("    warning: file descriptor %s was left open\n", detail);
    } else if (strcmp(what, "zombie") == 0) {
        printf("    warning: child process %s exited but was never waited for (zombie)\n",
               detail);
    } else {
        printf("    warning: child process %s was still running when the test ended\n",
               detail);
    }
    fflush(stdout);
}

LADDER_FN void ladder_check_leaks(const unsigned char *before) {
    unsigned char after[128];
    int fd;
    ladder_open_fds(after);
    for (fd = 0; fd < 1024; ++fd) {
        int was = before[fd / 8] & (1u << (fd % 8));
        int is = after[fd / 8] & (1u << (fd % 8));
        if (is && !was) {
            char link[64], target[512], detail[600];
            ssize_t n;
            snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
            n = readlink(link, target, sizeof target - 1);
            target[n > 0 ? n : 0] = '\0';
            snprintf(detail, sizeof detail, "%d -> %s", fd, target);
            ladder_warn("fd-leak", detail);
        }
    }
}

LADDER_FN void ladder_check_children(void) {
    for (;;) {
        int status;
        pid_t pid = waitpid(-1, &status, WNOHANG);
        char detail[32];
        if (pid > 0) {
            snprintf(detail, sizeof detail, "%d", (int)pid);
            ladder_warn("zombie", detail);
            continue;
        }
        if (pid == 0) {
            /* Children still running. The harness kills the test's whole
             * process group once the test process has exited. */
            ladder_warn("child-running", "(one or more)");
        }
        break;
    }
}

/* ------------------------------------------------------- running tests */

LADDER_FN int ladder_rm_tree(const char *path) {
    DIR *d = opendir(path);
    struct dirent *ent;
    char child[4096];
    struct stat st;
    if (d == NULL) {
        return unlink(path);
    }
    while ((ent = readdir(d)) != NULL) {
        if (strcmp(ent->d_name, ".") == 0 || strcmp(ent->d_name, "..") == 0) {
            continue;
        }
        snprintf(child, sizeof child, "%s/%s", path, ent->d_name);
        if (lstat(child, &st) == 0 && S_ISDIR(st.st_mode)) {
            chmod(child, 0700);
            ladder_rm_tree(child);
        } else {
            unlink(child);
        }
    }
    closedir(d);
    return rmdir(path);
}

LADDER_FN double ladder_now(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (double)ts.tv_sec + (double)ts.tv_nsec / 1e9;
}

LADDER_FN void ladder_run(const char *id, const char *description, void (*test)(void)) {
    const char *only = getenv("LADDER_ONLY");
    const char *tmo = getenv("LADDER_TIMEOUT");
    double timeout = tmo != NULL ? atof(tmo) : 5.0;
    char dir[4096];
    const char *base = getenv("TMPDIR");
    pid_t pid;
    int status = 0;
    double start;
    int finished = 0;

    if (only != NULL && strcmp(only, id) != 0) {
        return;
    }
    if (ladder_root[0] == '\0' && getcwd(ladder_root, sizeof ladder_root) == NULL) {
        strcpy(ladder_root, ".");
    }
    if (timeout <= 0) {
        timeout = 5.0;
    }
    snprintf(dir, sizeof dir, "%s/ladder-XXXXXX", base != NULL ? base : "/tmp");
    if (mkdtemp(dir) == NULL) {
        perror("ladder: mkdtemp");
        exit(3);
    }

    if (ladder_is_machine()) {
        printf("@@LADDER" LADDER_US "START" LADDER_US "%s" LADDER_US, id);
        ladder_put_field(stdout, description);
        putchar('\n');
    } else {
        printf("%s ... ", description);
    }
    fflush(stdout);
    fflush(stderr);

    pid = fork();
    if (pid < 0) {
        perror("ladder: fork");
        exit(3);
    }
    if (pid == 0) {
        unsigned char fds_before[128];
        setpgid(0, 0); /* own process group, so a hang can be killed as a whole */
        if (chdir(dir) != 0) {
            _exit(3);
        }
        ladder_id = id;
        ladder_failed_here = 0;
        if (!ladder_is_machine()) {
            putchar('\n');
        }
        ladder_open_fds(fds_before);
        test();
        fflush(stdout);
        ladder_check_children();
        ladder_check_leaks(fds_before);
        if (!ladder_failed_here) {
            if (ladder_is_machine()) {
                printf("@@LADDER" LADDER_US "PASS" LADDER_US "%s\n", id);
            } else {
                printf("    ok\n");
            }
        }
        fflush(stdout);
        _exit(ladder_failed_here ? 1 : 0);
    }

    setpgid(pid, pid);
    start = ladder_now();
    while (!finished) {
        pid_t r = waitpid(pid, &status, WNOHANG);
        if (r == pid) {
            finished = 1;
        } else if (r < 0 && errno != EINTR) {
            break;
        } else if (ladder_now() - start > timeout) {
            kill(-pid, SIGKILL);
            kill(pid, SIGKILL);
            waitpid(pid, &status, 0);
            if (ladder_is_machine()) {
                printf("@@LADDER" LADDER_US "TIMEOUT" LADDER_US "%s" LADDER_US "%g\n", id,
                       timeout);
            } else {
                printf("    FAILED: still running after %g seconds (infinite loop? "
                       "blocked on read() or wait()?)\n",
                       timeout);
            }
            fflush(stdout);
            ++ladder_failed;
            ladder_rm_tree(dir);
            return;
        } else {
            struct timespec pause = {0, 5 * 1000 * 1000};
            nanosleep(&pause, NULL);
        }
    }
    kill(-pid, SIGKILL); /* anything the test left running in its group */

    if (WIFSIGNALED(status)) {
        int sig = WTERMSIG(status);
        if (ladder_is_machine()) {
            printf("@@LADDER" LADDER_US "CRASH" LADDER_US "%s" LADDER_US "%d" LADDER_US "%s\n",
                   id, sig, ladder_signal_name(sig));
        } else {
            printf("    FAILED: the test process was killed by %s\n", ladder_signal_name(sig));
        }
        fflush(stdout);
        ++ladder_failed;
    } else if (WIFEXITED(status) && WEXITSTATUS(status) == 0) {
        ++ladder_passed;
    } else {
        if (!ladder_is_machine() && WIFEXITED(status) && WEXITSTATUS(status) != 1) {
            printf("    FAILED: the code under test called exit(%d)\n", WEXITSTATUS(status));
        }
        if (ladder_is_machine() && WIFEXITED(status) && WEXITSTATUS(status) != 1) {
            printf("@@LADDER" LADDER_US "FAIL" LADDER_US "%s" LADDER_US "0" LADDER_US
                   "exit" LADDER_US "exit()" LADDER_US "return" LADDER_US "exit(%d)\n",
                   id, WEXITSTATUS(status));
        }
        fflush(stdout);
        ++ladder_failed;
    }
    ladder_rm_tree(dir);
}

#define RUN_TEST(test, description) ladder_run(#test, (description), test)

LADDER_FN int ladder_done(void) {
    if (ladder_is_machine()) {
        printf("@@LADDER" LADDER_US "DONE" LADDER_US "%d" LADDER_US "%d\n", ladder_passed,
               ladder_failed);
    } else {
        printf("\n%d passed, %d failed\n", ladder_passed, ladder_failed);
    }
    fflush(stdout);
    return ladder_failed == 0 ? 0 : 1;
}

#endif /* LADDER_H */
