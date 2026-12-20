/*
 * ladder.h - a tiny test harness for CodeLadder exercises.
 *
 * It has no dependencies beyond the C standard library, avoids variadic
 * macros and setjmp, and so builds with both gcc/clang and the in-browser
 * xcc compiler.
 *
 * Output protocol (stdout). Fields are separated by the ASCII unit
 * separator (0x1F) and each record ends with '\n'. A record may start in
 * the middle of a line when the student's own printf output left no
 * trailing newline, so readers should search for the "@@LADDER" marker
 * rather than assume it starts a line.
 *
 *   @@LADDER<US>START<US><test id><US><description>
 *   @@LADDER<US>PASS<US><test id>
 *   @@LADDER<US>FAIL<US><test id><US><line><US><kind><US><expr><US><expected><US><actual>
 *   @@LADDER<US>DONE<US><passed><US><failed>
 *
 * <kind> is one of: int, u64, bool, double, str, null, notnull, array.
 * Strings in <expected>/<actual> are escaped C-style (\n, \t, \\, \x1f)
 * and wrapped in double quotes; a NULL string is printed as NULL.
 */
#ifndef LADDER_H
#define LADDER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define LADDER_US "\x1f"

int ladder_passed_count = 0;
int ladder_failed_count = 0;
int ladder_current_failed = 0;
static const char *ladder_current_id = "";

void ladder_put_escaped(const char *s) {
    if (s == NULL) {
        fputs("NULL", stdout);
        return;
    }
    putchar('"');
    for (; *s != '\0'; ++s) {
        unsigned char c = (unsigned char)*s;
        switch (c) {
        case '\n': fputs("\\n", stdout); break;
        case '\t': fputs("\\t", stdout); break;
        case '\r': fputs("\\r", stdout); break;
        case '\\': fputs("\\\\", stdout); break;
        case '"': fputs("\\\"", stdout); break;
        case 0x1f: fputs("\\x1f", stdout); break;
        default:
            if (c < 0x20) {
                printf("\\x%02x", c);
            } else {
                putchar(c);
            }
        }
    }
    putchar('"');
}

void ladder_put_text(const char *s) {
    /* Like ladder_put_escaped but without quotes: for expressions. */
    for (; *s != '\0'; ++s) {
        if (*s == '\n' || *s == 0x1f) {
            putchar(' ');
        } else {
            putchar(*s);
        }
    }
}

void ladder_fail_head(int line, const char *kind, const char *expr) {
    ladder_current_failed = 1;
    printf("@@LADDER" LADDER_US "FAIL" LADDER_US "%s" LADDER_US "%d" LADDER_US "%s" LADDER_US,
           ladder_current_id, line, kind);
    ladder_put_text(expr);
    fputs(LADDER_US, stdout);
}

void ladder_fail_end(void) {
    putchar('\n');
    fflush(stdout);
}

void ladder_fail_int(int line, const char *expr, long long expected, long long actual) {
    ladder_fail_head(line, "int", expr);
    printf("%lld" LADDER_US "%lld", expected, actual);
    ladder_fail_end();
}

void ladder_fail_u64(int line, const char *expr, unsigned long long expected,
                            unsigned long long actual) {
    ladder_fail_head(line, "u64", expr);
    printf("%llu" LADDER_US "%llu", expected, actual);
    ladder_fail_end();
}

void ladder_fail_bool(int line, const char *expr, int expected, int actual) {
    ladder_fail_head(line, "bool", expr);
    printf("%s" LADDER_US "%s", expected ? "true" : "false", actual ? "true" : "false");
    ladder_fail_end();
}

void ladder_fail_double(int line, const char *expr, double expected, double actual) {
    ladder_fail_head(line, "double", expr);
    printf("%.4f" LADDER_US "%.4f", expected, actual);
    ladder_fail_end();
}

void ladder_fail_str(int line, const char *expr, const char *expected, const char *actual) {
    ladder_fail_head(line, "str", expr);
    ladder_put_escaped(expected);
    fputs(LADDER_US, stdout);
    ladder_put_escaped(actual);
    ladder_fail_end();
}

void ladder_fail_null(int line, const char *expr, int expected_null) {
    ladder_fail_head(line, expected_null ? "null" : "notnull", expr);
    printf("%s" LADDER_US "%s", expected_null ? "NULL" : "not NULL",
           expected_null ? "not NULL" : "NULL");
    ladder_fail_end();
}

void ladder_put_ll_array(const long long *values, size_t len) {
    size_t i;
    putchar('{');
    for (i = 0; i < len; ++i) {
        printf(i == 0 ? "%lld" : ", %lld", values[i]);
    }
    putchar('}');
}

void ladder_put_ull_array(const unsigned long long *values, size_t len) {
    size_t i;
    putchar('{');
    for (i = 0; i < len; ++i) {
        printf(i == 0 ? "%llu" : ", %llu", values[i]);
    }
    putchar('}');
}

int ladder_int_array_equal(int line, const char *expr, const int *expected,
                                  size_t expected_len, const int *actual, size_t actual_len) {
    size_t i;
    long long e[256];
    long long a[256];
    int same = expected_len == actual_len;
    for (i = 0; same && i < expected_len; ++i) {
        same = expected[i] == actual[i];
    }
    if (same) {
        return 1;
    }
    for (i = 0; i < expected_len && i < 256; ++i) e[i] = expected[i];
    for (i = 0; actual != NULL && i < actual_len && i < 256; ++i) a[i] = actual[i];
    ladder_fail_head(line, "array", expr);
    ladder_put_ll_array(e, expected_len < 256 ? expected_len : 256);
    fputs(LADDER_US, stdout);
    if (actual == NULL && actual_len > 0) {
        fputs("NULL", stdout);
    } else {
        ladder_put_ll_array(a, actual_len < 256 ? actual_len : 256);
    }
    ladder_fail_end();
    return 0;
}

int ladder_u64_array_equal(int line, const char *expr, const uint64_t *expected,
                                  size_t expected_len, const uint64_t *actual,
                                  size_t actual_len) {
    size_t i;
    unsigned long long e[256];
    unsigned long long a[256];
    int same = expected_len == actual_len;
    for (i = 0; same && i < expected_len; ++i) {
        same = expected[i] == actual[i];
    }
    if (same) {
        return 1;
    }
    for (i = 0; i < expected_len && i < 256; ++i) e[i] = expected[i];
    for (i = 0; actual != NULL && i < actual_len && i < 256; ++i) a[i] = actual[i];
    ladder_fail_head(line, "array", expr);
    ladder_put_ull_array(e, expected_len < 256 ? expected_len : 256);
    fputs(LADDER_US, stdout);
    if (actual == NULL && actual_len > 0) {
        fputs("NULL", stdout);
    } else {
        ladder_put_ull_array(a, actual_len < 256 ? actual_len : 256);
    }
    ladder_fail_end();
    return 0;
}

int ladder_str_equal(const char *a, const char *b) {
    if (a == NULL || b == NULL) {
        return a == b;
    }
    return strcmp(a, b) == 0;
}

/* Assertions. Each one ends the current test on failure. */

#define ASSERT_EQ_INT(expected, actual)                                         \
    do {                                                                        \
        long long ladder_e_ = (long long)(expected);                            \
        long long ladder_a_ = (long long)(actual);                              \
        if (ladder_e_ != ladder_a_) {                                           \
            ladder_fail_int(__LINE__, #actual, ladder_e_, ladder_a_);           \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_EQ_U64(expected, actual)                                         \
    do {                                                                        \
        unsigned long long ladder_e_ = (unsigned long long)(expected);          \
        unsigned long long ladder_a_ = (unsigned long long)(actual);            \
        if (ladder_e_ != ladder_a_) {                                           \
            ladder_fail_u64(__LINE__, #actual, ladder_e_, ladder_a_);           \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_TRUE(actual)                                                     \
    do {                                                                        \
        if (!(actual)) {                                                        \
            ladder_fail_bool(__LINE__, #actual, 1, 0);                          \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_FALSE(actual)                                                    \
    do {                                                                        \
        if (actual) {                                                           \
            ladder_fail_bool(__LINE__, #actual, 0, 1);                          \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_EQ_DOUBLE(expected, actual, tolerance)                           \
    do {                                                                        \
        double ladder_e_ = (double)(expected);                                  \
        double ladder_a_ = (double)(actual);                                    \
        double ladder_d_ = ladder_e_ > ladder_a_ ? ladder_e_ - ladder_a_        \
                                                 : ladder_a_ - ladder_e_;       \
        if (!(ladder_d_ <= (tolerance))) {                                      \
            ladder_fail_double(__LINE__, #actual, ladder_e_, ladder_a_);        \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_EQ_STR(expected, actual)                                         \
    do {                                                                        \
        const char *ladder_e_ = (expected);                                     \
        const char *ladder_a_ = (actual);                                       \
        if (!ladder_str_equal(ladder_e_, ladder_a_)) {                          \
            ladder_fail_str(__LINE__, #actual, ladder_e_, ladder_a_);           \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_NULL(actual)                                                     \
    do {                                                                        \
        if ((actual) != NULL) {                                                 \
            ladder_fail_null(__LINE__, #actual, 1);                             \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_NOT_NULL(actual)                                                 \
    do {                                                                        \
        if ((actual) == NULL) {                                                 \
            ladder_fail_null(__LINE__, #actual, 0);                             \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_EQ_INT_ARRAY(expected, expected_len, actual, actual_len)         \
    do {                                                                        \
        if (!ladder_int_array_equal(__LINE__, #actual, (expected),              \
                                    (expected_len), (actual), (actual_len))) {  \
            return;                                                             \
        }                                                                       \
    } while (0)

#define ASSERT_EQ_U64_ARRAY(expected, expected_len, actual, actual_len)         \
    do {                                                                        \
        if (!ladder_u64_array_equal(__LINE__, #actual, (expected),              \
                                    (expected_len), (actual), (actual_len))) {  \
            return;                                                             \
        }                                                                       \
    } while (0)

/* Running tests. */

void ladder_run(const char *id, const char *description, void (*test)(void)) {
    ladder_current_id = id;
    ladder_current_failed = 0;
    printf("@@LADDER" LADDER_US "START" LADDER_US "%s" LADDER_US, id);
    ladder_put_text(description);
    putchar('\n');
    fflush(stdout);
    test();
    if (ladder_current_failed) {
        ++ladder_failed_count;
    } else {
        ++ladder_passed_count;
        printf("@@LADDER" LADDER_US "PASS" LADDER_US "%s\n", id);
        fflush(stdout);
    }
}

#define RUN_TEST(test, description) ladder_run(#test, (description), test)

int ladder_done(void) {
    printf("@@LADDER" LADDER_US "DONE" LADDER_US "%d" LADDER_US "%d\n", ladder_passed_count,
           ladder_failed_count);
    fflush(stdout);
    return ladder_failed_count == 0 ? 0 : 1;
}

#endif /* LADDER_H */
