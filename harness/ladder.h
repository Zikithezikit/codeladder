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
 *   @@LADDER|WARN|<id>|memory-leak|<bytes>   (sanitizer builds only, see below)
 *   @@LADDER|DONE|<passed>|<failed>
 *
 * Every test that starts ends with exactly one PASS, FAIL (one or more),
 * CRASH or TIMEOUT record; WARN records come before PASS. A test whose
 * process ends early (the code under test called exit() or _exit()) gets
 * FAIL|<id>|0|exit|exit()|return|exit(<code>). When the harness itself
 * cannot prepare a test (ladder_write_file() cannot create its file, or
 * the test directory cannot be entered) the test gets
 * FAIL|<id>|0|setup|<what> <path>|success|-1 <errno name>. When a process
 * the code under test forked returns into the test instead of ending
 * (it should have called _exit()), the test fails with
 * FAIL|<id>|0|escaped|fork()|_exit()|return; assertions that process
 * fails count as failures of the test too. Warnings are
 * only reported for tests that otherwise passed. A record may start
 * mid-line when the code under test printed text without a trailing
 * newline: readers should look for "@@LADDER" anywhere in a line. <kind>
 * is one of int, bool, str, null, notnull, mem, syscall, errno, file,
 * exit, setup, escaped, oct (octal, for modes). Strings in <expected>/<actual> are
 * C-escaped and quoted (bytes below 0x20 and from 0x7f up as \xNN, so
 * records are always ASCII); NULL is printed as NULL, and a file that
 * exists but cannot be read (no permission, or it is a directory) as
 * UNREADABLE <errno name>. Errno names are the E... constants; a value
 * the harness does not name is printed as "errno <number>". Likewise a
 * signal it does not name is "signal <number>" (real-time signals are
 * SIGRTMIN+<n>).
 * Values over 160 bytes are shown as a window around the first difference,
 * with "..." marks, the total length and the offset of that difference.
 *
 * ASSERT_SYSCALL and ASSERT_ERRNO set errno to 0 and then evaluate their
 * argument, so put the call itself inside the macro, not a saved result.
 * When a test must clean up before it can assert (reap a child, restore a
 * limit), save the result and errno and use
 * ASSERT_SAVED_SYSCALL(result, saved_errno, "text shown for the call").
 * ASSERT_EQ_ERRNO(expected, actual) compares error numbers that a function
 * returns (pthread style) and shows them by name.
 *
 * Built with AddressSanitizer (make sanitize), the harness also runs
 * LeakSanitizer at the end of each test that passed, and reports leaked
 * heap memory as a memory-leak warning after LeakSanitizer's own report.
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
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define LADDER_US "\x1f"

/* AddressSanitizer builds (make sanitize) also check for leaked memory. */
#if defined(__SANITIZE_ADDRESS__)
#define LADDER_ASAN 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define LADDER_ASAN 1
#endif
#endif
#ifdef LADDER_ASAN
#include <sanitizer/lsan_interface.h>
#endif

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
static FILE *ladder_out = NULL;      /* in the child: private copy of stdout */
static pid_t ladder_test_pid = 0;    /* in the child: the test process itself */
static volatile int *ladder_outcome = NULL; /* shared with the child: see ladder_run */

/* Harness records go through a private duplicate of stdout, so code under
 * test that closes or reopens stdout cannot hide them. */
#define LADDER_OUT (ladder_out != NULL ? ladder_out : stdout)

#define LADDER_OUTCOME_NONE 0
#define LADDER_OUTCOME_PASS 1
#define LADDER_OUTCOME_FAIL 2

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
    case ENODEV: return "ENODEV";
    case ETXTBSY: return "ETXTBSY";
    case EDOM: return "EDOM";
    case EDEADLK: return "EDEADLK";
    case ENOLCK: return "ENOLCK";
    case EOVERFLOW: return "EOVERFLOW";
    case EILSEQ: return "EILSEQ";
    case EDESTADDRREQ: return "EDESTADDRREQ";
    case EMSGSIZE: return "EMSGSIZE";
    case EPROTOTYPE: return "EPROTOTYPE";
    case ENOPROTOOPT: return "ENOPROTOOPT";
    case EPROTONOSUPPORT: return "EPROTONOSUPPORT";
    case EOPNOTSUPP: return "EOPNOTSUPP";
    case EAFNOSUPPORT: return "EAFNOSUPPORT";
    case EADDRNOTAVAIL: return "EADDRNOTAVAIL";
    case ENETDOWN: return "ENETDOWN";
    case ENETUNREACH: return "ENETUNREACH";
    case ECONNABORTED: return "ECONNABORTED";
    case ENOBUFS: return "ENOBUFS";
    case EISCONN: return "EISCONN";
    case ESHUTDOWN: return "ESHUTDOWN";
    case EHOSTUNREACH: return "EHOSTUNREACH";
    case EALREADY: return "EALREADY";
    case EINPROGRESS: return "EINPROGRESS";
    case ECANCELED: return "ECANCELED";
    default: {
        /* Not named here: "errno <number>", so the value is not lost. */
        static char other[32];
        snprintf(other, sizeof other, "errno %d", e);
        return other;
    }
    }
}

LADDER_FN const char *ladder_signal_name(int sig) {
    static char other[32];
#ifdef SIGRTMIN
    if (sig >= SIGRTMIN && sig <= SIGRTMAX) {
        snprintf(other, sizeof other, "SIGRTMIN+%d", sig - SIGRTMIN);
        return other;
    }
#endif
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
    case SIGCONT: return "SIGCONT";
    case SIGSTOP: return "SIGSTOP";
    case SIGTSTP: return "SIGTSTP";
    case SIGTTIN: return "SIGTTIN";
    case SIGTTOU: return "SIGTTOU";
    case SIGURG: return "SIGURG";
    case SIGXCPU: return "SIGXCPU";
    case SIGXFSZ: return "SIGXFSZ";
    case SIGVTALRM: return "SIGVTALRM";
    case SIGPROF: return "SIGPROF";
    case SIGWINCH: return "SIGWINCH";
#ifdef SIGIO
    case SIGIO: return "SIGIO";
#endif
#ifdef SIGPWR
    case SIGPWR: return "SIGPWR";
#endif
#ifdef SIGSTKFLT
    case SIGSTKFLT: return "SIGSTKFLT";
#endif
    default:
        /* Not named here: "signal <number>", so the value is not lost. */
        snprintf(other, sizeof other, "signal %d", sig);
        return other;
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
            if (c < 0x20 || c >= 0x7f) {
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

LADDER_FN void ladder_setup_failed(const char *what, const char *path, int err);

/* Write a whole file (creating or truncating it). Ends the test with a
 * setup failure on error. */
LADDER_FN void ladder_write_file(const char *path, const char *contents) {
    FILE *f = fopen(path, "w");
    if (f == NULL) {
        ladder_setup_failed("create", path, errno);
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
            if (ferror(f)) {
                /* e.g. EISDIR: fopen() succeeds on a directory, read() fails */
                int err = errno != 0 ? errno : EIO;
                fclose(f);
                free(buf);
                errno = err;
                return NULL;
            }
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
    /* Also from a process the code under test forked that returned into the
     * test: its failed assertions fail the test. */
    if (ladder_outcome != NULL && ladder_test_pid != 0) {
        *ladder_outcome = LADDER_OUTCOME_FAIL;
    }
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "@@LADDER" LADDER_US "FAIL" LADDER_US "%s" LADDER_US "%d" LADDER_US "%s" LADDER_US,
               ladder_id, line, kind);
        ladder_put_field(LADDER_OUT, expr);
        fputs(LADDER_US, LADDER_OUT);
    } else if (strcmp(kind, "escaped") != 0) {
        fprintf(LADDER_OUT, "    line %d: %s\n", line, expr);
    }
}

LADDER_FN void ladder_fail_end(void) {
    if (ladder_is_machine()) {
        fputc('\n', LADDER_OUT);
    }
    fflush(LADDER_OUT);
}

/* The harness itself could not prepare the test (create a file, enter
 * the test directory): not the code under test's doing, so it gets its
 * own kind, "setup". Ends the test process. */
LADDER_FN void ladder_setup_failed(const char *what, const char *path, int err) {
    char expr[256];
    if (ladder_test_pid == 0 || getpid() != ladder_test_pid) {
        /* Outside a test process: nothing to attach a record to. */
        fprintf(stderr, "ladder: cannot %s %s: %s\n", what, path, strerror(err));
        _exit(3);
    }
    snprintf(expr, sizeof expr, "%s %s", what, path);
    fflush(NULL); /* keep what the code under test printed so far */
    ladder_fail_begin(0, "setup", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "success" LADDER_US "-1 %s", ladder_errno_name(err));
    } else {
        fprintf(LADDER_OUT, "      the test could not set up its files: %s (%s)\n",
                ladder_errno_name(err), strerror(err));
    }
    ladder_fail_end();
    _exit(1);
}

LADDER_FN void ladder_report_int(int line, const char *expr, long long expected, long long actual) {
    ladder_fail_begin(line, "int", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "%lld" LADDER_US "%lld", expected, actual);
    } else {
        fprintf(LADDER_OUT, "      expected: %lld\n      actual:   %lld\n", expected, actual);
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_oct(int line, const char *expr, long long expected, long long actual) {
    ladder_fail_begin(line, "oct", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "%#llo" LADDER_US "%#llo", expected, actual);
    } else {
        fprintf(LADDER_OUT, "      expected: %#llo\n      actual:   %#llo\n", expected, actual);
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_bool(int line, const char *expr, int expected) {
    ladder_fail_begin(line, "bool", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "%s" LADDER_US "%s", expected ? "true" : "false", expected ? "false" : "true");
    } else {
        fprintf(LADDER_OUT, "      expected it to be %s\n", expected ? "true" : "false");
    }
    ladder_fail_end();
}

/* Values longer than this are shown as a window around the first byte
 * where expected and actual differ, plus their lengths. */
#define LADDER_SHOW_MAX 160

LADDER_FN size_t ladder_first_diff(const char *a, size_t al, const char *b, size_t bl) {
    size_t i = 0, n = al < bl ? al : bl;
    while (i < n && a[i] == b[i]) {
        ++i;
    }
    return i;
}

/* One value: whole if short, otherwise "..."-marked window starting at
 * from, then its total length. */
LADDER_FN void ladder_put_window(FILE *out, const char *s, size_t len, size_t from, int whole) {
    size_t n;
    if (whole) {
        ladder_put_escaped(out, s, len);
        return;
    }
    if (from > len) {
        from = len;
    }
    n = len - from < 112 ? len - from : 112;
    if (from > 0) {
        fputs("...", out);
    }
    ladder_put_escaped(out, s + from, n);
    if (from + n < len) {
        fputs("...", out);
    }
    fprintf(out, " (%zu bytes)", len);
}

/* Expected and actual, separated by sep. actual may be NULL (printed as
 * missing_text). */
LADDER_FN void ladder_put_pair(FILE *out, const char *expected, size_t el, const char *actual, size_t al,
                            const char *sep, const char *missing_text) {
    int whole = el <= LADDER_SHOW_MAX && (actual == NULL || al <= LADDER_SHOW_MAX);
    size_t d = actual != NULL ? ladder_first_diff(expected, el, actual, al) : 0;
    size_t from = d > 48 ? d - 48 : 0;
    ladder_put_window(out, expected, el, from, whole);
    fputs(sep, out);
    if (actual == NULL) {
        fputs(missing_text, out);
    } else {
        ladder_put_window(out, actual, al, from, whole);
        if (!whole) {
            fprintf(out, ", first difference at byte %zu", d);
        }
    }
}

LADDER_FN void ladder_report_str(int line, const char *expr, const char *expected, const char *actual) {
    ladder_fail_begin(line, "str", expr);
    if (expected == NULL || actual == NULL) {
        if (ladder_is_machine()) {
            ladder_put_str(LADDER_OUT, expected);
            fputs(LADDER_US, LADDER_OUT);
            ladder_put_str(LADDER_OUT, actual);
        } else {
            fputs("      expected: ", LADDER_OUT);
            ladder_put_str(LADDER_OUT, expected);
            fputs("\n      actual:   ", LADDER_OUT);
            ladder_put_str(LADDER_OUT, actual);
            fputc('\n', LADDER_OUT);
        }
    } else if (ladder_is_machine()) {
        ladder_put_pair(LADDER_OUT, expected, strlen(expected), actual, strlen(actual), LADDER_US, "NULL");
    } else {
        fputs("      expected: ", LADDER_OUT);
        ladder_put_pair(LADDER_OUT, expected, strlen(expected), actual, strlen(actual),
                        "\n      actual:   ", "NULL");
        fputc('\n', LADDER_OUT);
    }
    ladder_fail_end();
}

/* actual == NULL: the file could not be read; err says why (ENOENT: it
 * does not exist). */
LADDER_FN void ladder_report_mem(int line, const char *expr, const char *kind, const char *expected,
                              size_t expected_len, const char *actual, size_t actual_len, int err) {
    char missing[64];
    ladder_fail_begin(line, kind, expr);
    if (ladder_is_machine()) {
        if (err == 0 || err == ENOENT) {
            snprintf(missing, sizeof missing, "NULL");
        } else {
            snprintf(missing, sizeof missing, "UNREADABLE %s", ladder_errno_name(err));
        }
        ladder_put_pair(LADDER_OUT, expected, expected_len, actual, actual_len, LADDER_US, missing);
    } else {
        if (err == 0 || err == ENOENT) {
            snprintf(missing, sizeof missing, "(file missing)");
        } else {
            snprintf(missing, sizeof missing, "(the file exists but cannot be read: %s)",
                     ladder_errno_name(err));
        }
        fputs("      expected: ", LADDER_OUT);
        ladder_put_pair(LADDER_OUT, expected, expected_len, actual, actual_len, "\n      actual:   ",
                        missing);
        fputc('\n', LADDER_OUT);
    }
    ladder_fail_end();
}

LADDER_FN void ladder_report_null(int line, const char *expr, int expected_null) {
    ladder_fail_begin(line, expected_null ? "null" : "notnull", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "%s" LADDER_US "%s", expected_null ? "NULL" : "not NULL",
               expected_null ? "not NULL" : "NULL");
    } else {
        fprintf(LADDER_OUT, "      expected %s\n", expected_null ? "NULL" : "a non-NULL pointer");
    }
    ladder_fail_end();
}

/* A call that should have succeeded returned -1. */
LADDER_FN void ladder_report_syscall(int line, const char *expr, int err) {
    ladder_fail_begin(line, "syscall", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "success" LADDER_US "-1 %s", ladder_errno_name(err));
    } else {
        fprintf(LADDER_OUT, "      returned -1, errno = %s (%s)\n", ladder_errno_name(err), strerror(err));
    }
    ladder_fail_end();
}

/* A call that should have failed with a given errno did something else. */
LADDER_FN void ladder_report_errno(int line, const char *expr, int expected_err, long long ret,
                                int actual_err) {
    ladder_fail_begin(line, "errno", expr);
    if (ladder_is_machine()) {
        fprintf(LADDER_OUT, "-1 %s" LADDER_US, ladder_errno_name(expected_err));
        if (ret == -1) {
            fprintf(LADDER_OUT, "-1 %s", ladder_errno_name(actual_err));
        } else {
            fprintf(LADDER_OUT, "%lld", ret);
        }
    } else {
        fprintf(LADDER_OUT, "      expected: -1 with errno = %s\n", ladder_errno_name(expected_err));
        if (ret == -1) {
            fprintf(LADDER_OUT, "      actual:   -1 with errno = %s\n", ladder_errno_name(actual_err));
        } else {
            fprintf(LADDER_OUT, "      actual:   %lld (no error)\n", ret);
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

/* Like ASSERT_EQ_INT, but shows the values in octal: for file modes. */
#define ASSERT_EQ_OCT(expected, actual)                                             \
    do {                                                                            \
        long long ladder_e_ = (long long)(expected);                                \
        long long ladder_a_ = (long long)(actual);                                  \
        if (ladder_e_ != ladder_a_) {                                               \
            ladder_report_oct(__LINE__, #actual, ladder_e_, ladder_a_);             \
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
                              ladder_a_, ladder_al_, 0);                            \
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

/* A result saved earlier (with its errno) must not be -1. For tests that
 * clean up before they assert; `text` is what the report calls the call. */
#define ASSERT_SAVED_SYSCALL(result, saved_errno, text)                             \
    do {                                                                            \
        if ((long long)(result) == -1) {                                            \
            ladder_report_syscall(__LINE__, (text), (saved_errno));                 \
            return;                                                                 \
        }                                                                           \
    } while (0)

/* Error numbers returned as values (pthread_create, posix_spawn, ...):
 * compared as numbers, shown by name. */
#define ASSERT_EQ_ERRNO(expected, actual)                                           \
    do {                                                                            \
        int ladder_e_ = (int)(expected);                                            \
        int ladder_a_ = (int)(actual);                                              \
        if (ladder_e_ != ladder_a_) {                                               \
            char ladder_en_[32], ladder_an_[32];                                    \
            snprintf(ladder_en_, sizeof ladder_en_, "%s", ladder_errno_name(ladder_e_)); \
            snprintf(ladder_an_, sizeof ladder_an_, "%s", ladder_errno_name(ladder_a_)); \
            ladder_report_str(__LINE__, #actual, ladder_en_, ladder_an_);           \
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
        char *ladder_c_;                                                            \
        errno = 0;                                                                  \
        ladder_c_ = ladder_read_file((path), &ladder_len_);                         \
        if (ladder_c_ == NULL || ladder_len_ != strlen(ladder_e_) ||                \
            memcmp(ladder_c_, ladder_e_, ladder_len_)) {                            \
            ladder_report_mem(__LINE__, "contents of " #path, "file", ladder_e_,    \
                              strlen(ladder_e_), ladder_c_, ladder_len_,            \
                              ladder_c_ == NULL ? errno : 0);                       \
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
        fprintf(LADDER_OUT, "@@LADDER" LADDER_US "WARN" LADDER_US "%s" LADDER_US "%s" LADDER_US, ladder_id,
               what);
        ladder_put_field(LADDER_OUT, detail);
        fputc('\n', LADDER_OUT);
    } else if (strcmp(what, "fd-leak") == 0) {
        fprintf(LADDER_OUT, "    warning: file descriptor %s was left open\n", detail);
    } else if (strcmp(what, "zombie") == 0) {
        fprintf(LADDER_OUT, "    warning: child process %s exited but was never waited for (zombie)\n",
               detail);
    } else if (strcmp(what, "memory-leak") == 0) {
        fprintf(LADDER_OUT, "    warning: heap memory was never freed (see LeakSanitizer's report above)\n");
    } else {
        fprintf(LADDER_OUT, "    warning: child process %s was still running when the test ended\n",
               detail);
    }
    fflush(LADDER_OUT);
}

/* With AddressSanitizer: run LeakSanitizer now (the test process ends with
 * _exit(), so its exit-time check never runs). It prints its own report to
 * stderr. */
LADDER_FN void ladder_check_memory(void) {
#ifdef LADDER_ASAN
    struct rlimit rl;
    pid_t probe;
    /* LeakSanitizer starts a tracer thread and maps memory: lift limits the
     * test lowered (soft ones can go back up to the hard limit), and skip
     * the check if a process still cannot be created. */
    if (getrlimit(RLIMIT_NPROC, &rl) == 0 && rl.rlim_cur != rl.rlim_max) {
        rl.rlim_cur = rl.rlim_max;
        setrlimit(RLIMIT_NPROC, &rl);
    }
    if (getrlimit(RLIMIT_AS, &rl) == 0 && rl.rlim_cur != rl.rlim_max) {
        rl.rlim_cur = rl.rlim_max;
        setrlimit(RLIMIT_AS, &rl);
    }
    fflush(NULL);
    probe = fork();
    if (probe < 0) {
        return;
    }
    if (probe == 0) {
        _exit(0);
    }
    waitpid(probe, NULL, 0);
    if (__lsan_do_recoverable_leak_check()) {
        ladder_warn("memory-leak", "see the LeakSanitizer report");
    }
#endif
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
            {
                /* Mark directories (an unclosed DIR *) with a trailing '/'. */
                struct stat st;
                size_t tl = strlen(target);
                if (fstat(fd, &st) == 0 && S_ISDIR(st.st_mode) && tl > 0 && tl + 1 < sizeof target &&
                    target[tl - 1] != '/') {
                    target[tl] = '/';
                    target[tl + 1] = '\0';
                }
            }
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

/* In the child: a private, close-on-exec copy of stdout for harness
 * records, placed at a high descriptor number so it does not disturb
 * tests that look at the lowest free descriptor. */
LADDER_FN void ladder_open_private_out(void) {
    int fd = fcntl(1, F_DUPFD_CLOEXEC, 100);
    if (fd < 0) {
        fd = fcntl(1, F_DUPFD_CLOEXEC, 3);
    }
    if (fd >= 0) {
        ladder_out = fdopen(fd, "w");
        if (ladder_out == NULL) {
            close(fd);
        }
    }
}

LADDER_FN void ladder_human_result(const char *tag, const char *description) {
    printf("[ %-8s ] %s\n", tag, description);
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
    int outcome;

    if (only != NULL && strcmp(only, id) != 0) {
        return;
    }
    if (ladder_root[0] == '\0' && getcwd(ladder_root, sizeof ladder_root) == NULL) {
        strcpy(ladder_root, ".");
    }
    if (timeout <= 0) {
        timeout = 5.0;
    }
    /* The child records here whether it finished the test (pass or fail).
     * If the code under test ends the process early, e.g. with exit(0),
     * the outcome stays NONE and the test fails. */
    if (ladder_outcome == NULL) {
        void *m = mmap(NULL, sizeof(int), PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
        if (m == MAP_FAILED) {
            perror("ladder: mmap");
            exit(3);
        }
        ladder_outcome = (volatile int *)m;
    }
    *ladder_outcome = LADDER_OUTCOME_NONE;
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
        ladder_human_result("RUN", description);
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
        ladder_id = id;
        ladder_failed_here = 0;
        ladder_test_pid = getpid();
        ladder_open_private_out();
        if (chdir(dir) != 0) {
            ladder_setup_failed("enter the test directory", dir, errno);
        }
        ladder_open_fds(fds_before);
        test();
        if (getpid() != ladder_test_pid) {
            /* A process the code under test forked returned into the test
             * instead of ending with _exit(): that is a bug in the code under
             * test (the child would go on running the caller's code). */
            fflush(NULL);
            ladder_fail_begin(0, "escaped", "fork()");
            if (ladder_is_machine()) {
                fputs("_exit()" LADDER_US "return", LADDER_OUT);
            } else {
                fprintf(LADDER_OUT, "      a child process (pid %d) forked by the code under test returned into\n"
                        "      the test instead of ending with _exit()\n", (int)getpid());
            }
            ladder_fail_end();
            _exit(0);
        }
        /* Flush whatever the code under test printed. fflush(NULL) only
         * touches streams that are still open, so it is safe even if the
         * code under test closed stdout. */
        fflush(NULL);
        if (*ladder_outcome == LADDER_OUTCOME_FAIL) {
            ladder_failed_here = 1; /* a forked process failed an assertion */
        }
        if (!ladder_failed_here) {
            /* Only report leaks of a test that otherwise passed: a failed
             * assertion leaves the test's own descriptors open. */
            ladder_check_children();
            ladder_check_leaks(fds_before);
            ladder_check_memory();
        }
        fflush(NULL);
        *ladder_outcome = ladder_failed_here ? LADDER_OUTCOME_FAIL : LADDER_OUTCOME_PASS;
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
                printf("    still running after %g seconds (an infinite loop? blocked in read() "
                       "or wait()?\n    a mutex or semaphore that was never released?)\n",
                       timeout);
                ladder_human_result("TIMEOUT", description);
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
    outcome = *ladder_outcome;

    if (WIFSIGNALED(status)) {
        int sig = WTERMSIG(status);
        if (ladder_is_machine()) {
            printf("@@LADDER" LADDER_US "CRASH" LADDER_US "%s" LADDER_US "%d" LADDER_US "%s\n",
                   id, sig, ladder_signal_name(sig));
        } else {
            printf("    the test process was killed by %s\n", ladder_signal_name(sig));
            ladder_human_result("CRASHED", description);
        }
        ++ladder_failed;
    } else if (outcome == LADDER_OUTCOME_PASS && WIFEXITED(status) && WEXITSTATUS(status) == 0) {
        if (ladder_is_machine()) {
            printf("@@LADDER" LADDER_US "PASS" LADDER_US "%s\n", id);
        } else {
            ladder_human_result("OK", description);
        }
        ++ladder_passed;
    } else if (outcome == LADDER_OUTCOME_FAIL) {
        /* The failure was already reported by the assertion. */
        if (!ladder_is_machine()) {
            ladder_human_result("FAILED", description);
        }
        ++ladder_failed;
    } else {
        /* The process ended before the test finished: the code under test
         * called exit() or _exit(). */
        int code = WIFEXITED(status) ? WEXITSTATUS(status) : -1;
        if (ladder_is_machine()) {
            printf("@@LADDER" LADDER_US "FAIL" LADDER_US "%s" LADDER_US "0" LADDER_US
                   "exit" LADDER_US "exit()" LADDER_US "return" LADDER_US "exit(%d)\n",
                   id, code);
        } else {
            printf("    the test process ended with status %d before the test finished\n"
                   "    (did the code under test call exit() or _exit()? with make sanitize,\n"
                   "    look for a sanitizer report above)\n",
                   code);
            ladder_human_result("FAILED", description);
        }
        ++ladder_failed;
    }
    fflush(stdout);
    ladder_rm_tree(dir);
}

#define RUN_TEST(test, description) ladder_run(#test, (description), test)

LADDER_FN int ladder_done(void) {
    const char *only = getenv("LADDER_ONLY");
    int ran = ladder_passed + ladder_failed;
    if (ladder_is_machine()) {
        printf("@@LADDER" LADDER_US "DONE" LADDER_US "%d" LADDER_US "%d\n", ladder_passed,
               ladder_failed);
    } else if (only != NULL && ran == 0) {
        printf("\nNo test is named \"%s\" (LADDER_ONLY). Test names are the test_... functions "
               "in the test file.\n",
               only);
    } else {
        printf("\n%d passed, %d failed\n", ladder_passed, ladder_failed);
        if (only != NULL) {
            printf("Ran only %s (LADDER_ONLY): run without it for the full suite.\n", only);
        } else if (ladder_failed == 0 && ladder_passed > 0) {
            printf("All tests passed. Well done!\n");
        }
    }
    fflush(stdout);
    if (only != NULL && ran == 0) {
        return 2;
    }
    return ladder_failed == 0 ? 0 : 1;
}

#endif /* LADDER_H */
