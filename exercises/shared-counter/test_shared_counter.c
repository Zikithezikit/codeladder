#include "ladder.h"

#include <errno.h>
#include <semaphore.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "shared_counter.h"

static void sleep_ms(long ms) {
    struct timespec t = {ms / 1000, (ms % 1000) * 1000000L};
    while (nanosleep(&t, &t) == -1 && errno == EINTR) {
    }
}

/* A starting gate: children wait at it until the parent opens it, so that
 * they all start adding at the same moment. */
static int gate[2] = {-1, -1};

static int gate_create(void) {
    return pipe(gate);
}

/* In a child: wait until the gate opens (read() sees end of file). */
static void gate_wait(void) {
    char x;
    if (gate[0] == -1) {
        return;
    }
    close(gate[1]);
    while (read(gate[0], &x, 1) == -1 && errno == EINTR) {
    }
    close(gate[0]);
}

/* In the parent: let every waiting child go. */
static void gate_open(void) {
    close(gate[0]);
    close(gate[1]);
    gate[0] = gate[1] = -1;
}

/* Fork n children that each call counter_add(c, delta) times times (after
 * the gate opens, if there is one). A child exits with 0 if every call
 * returned 0. */
static int start_adders(struct counter *c, int n, int times, long delta, pid_t *pids) {
    int i, j;
    for (i = 0; i < n; ++i) {
        pids[i] = fork();
        if (pids[i] == -1) {
            return -1;
        }
        if (pids[i] == 0) {
            int failed = 0;
            gate_wait();
            for (j = 0; j < times; ++j) {
                failed |= counter_add(c, delta) != 0;
            }
            _exit(failed);
        }
    }
    return 0;
}

/* Wait for n children; returns how many did not exit with status 0. */
static int wait_all(int n, const pid_t *pids) {
    int i, bad = 0, status;
    for (i = 0; i < n; ++i) {
        if (waitpid(pids[i], &status, 0) == -1 || !WIFEXITED(status) ||
            WEXITSTATUS(status) != 0) {
            ++bad;
        }
    }
    return bad;
}

/* Wait up to ms milliseconds for pid to end. Returns 1 if it ended (and was
 * reaped, its wait status in *status), 0 if it is still running. */
static int ended_within_status(pid_t pid, long ms, int *status) {
    long waited;
    for (waited = 0; waited < ms; waited += 5) {
        if (waitpid(pid, status, WNOHANG) == pid) {
            return 1;
        }
        sleep_ms(5);
    }
    return waitpid(pid, status, WNOHANG) == pid;
}

/* The permissions column of the /proc/self/maps line that covers addr, e.g.
 * "rw-s" for a shared mapping, or "" if no mapping covers it. */
static void mapping_permissions(const void *addr, char perms[5]) {
    FILE *maps = fopen("/proc/self/maps", "r");
    char line[512];
    unsigned long start, end, a = (unsigned long)addr;
    perms[0] = '\0';
    if (maps == NULL) {
        return;
    }
    while (fgets(line, sizeof line, maps) != NULL) {
        char p[5];
        if (sscanf(line, "%lx-%lx %4s", &start, &end, p) == 3 && start <= a && a < end) {
            memcpy(perms, p, 5);
            break;
        }
    }
    fclose(maps);
}

static void test_creates_a_counter_at_zero_with_a_free_lock(void) {
    struct counter *c = counter_create();
    int lock_value = -1;
    ASSERT_NOT_NULL(c);
    ASSERT_EQ_INT(0, c->value);
    ASSERT_SYSCALL(sem_getvalue(&c->lock, &lock_value));
    ASSERT_EQ_INT(1, lock_value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void test_the_counter_lives_in_a_shared_mapping(void) {
    struct counter *c = counter_create();
    char perms[5];
    ASSERT_NOT_NULL(c);
    mapping_permissions(c, perms);
    /* "s" means MAP_SHARED, "p" private (malloc, or MAP_PRIVATE). */
    ASSERT_EQ_STR("rw-s", perms);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void test_adds_and_subtracts_in_one_process(void) {
    struct counter *c = counter_create();
    int lock_value = -1;
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(counter_add(c, 5));
    /* counter_add released the lock again (else the next add would wait
     * for it forever). */
    ASSERT_SYSCALL(sem_getvalue(&c->lock, &lock_value));
    ASSERT_EQ_INT(1, lock_value);
    ASSERT_SYSCALL(counter_add(c, 10));
    ASSERT_SYSCALL(counter_add(c, -3));
    ASSERT_EQ_INT(12, c->value);
    ASSERT_SYSCALL(sem_getvalue(&c->lock, &lock_value));
    ASSERT_EQ_INT(1, lock_value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void test_the_parent_sees_what_a_child_added(void) {
    struct counter *c = counter_create();
    pid_t pid;
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(counter_add(c, 100));
    ASSERT_SYSCALL(start_adders(c, 1, 1, 42, &pid));
    ASSERT_EQ_INT(0, wait_all(1, &pid));
    ASSERT_EQ_INT(142, c->value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void test_concurrent_children_lose_no_update(void) {
    struct counter *c = counter_create();
    pid_t pids[4];
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(gate_create());
    ASSERT_SYSCALL(start_adders(c, 4, 2000, 1, pids));
    gate_open();
    ASSERT_EQ_INT(0, wait_all(4, pids));
    ASSERT_EQ_INT(8000, c->value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void test_children_adding_and_subtracting_cancel_out(void) {
    struct counter *c = counter_create();
    pid_t pids[4];
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(gate_create());
    ASSERT_SYSCALL(start_adders(c, 2, 1500, 3, pids));
    ASSERT_SYSCALL(start_adders(c, 2, 1500, -3, pids + 2));
    gate_open();
    ASSERT_SYSCALL(counter_add(c, 7));
    ASSERT_EQ_INT(0, wait_all(4, pids));
    ASSERT_EQ_INT(7, c->value);
    ASSERT_SYSCALL(counter_destroy(c));
}

/* Fork a child that tells the parent (through a pipe) that it is about to
 * call counter_add(c, 1), then calls it, and exits with 0 if it returned 0.
 * With on_usr1 set, the child first installs it as the SIGUSR1 handler,
 * without SA_RESTART, so a signal makes a waiting sem_wait fail with EINTR.
 * Returns the child's pid after it is ready. */
static pid_t start_one_adder(struct counter *c, void (*on_usr1)(int)) {
    int ready[2];
    char x;
    pid_t pid;
    if (pipe(ready) == -1) {
        return -1;
    }
    pid = fork();
    if (pid == 0) {
        if (on_usr1 != NULL) {
            struct sigaction sa;
            memset(&sa, 0, sizeof sa);
            sa.sa_handler = on_usr1;
            sigemptyset(&sa.sa_mask);
            sa.sa_flags = 0; /* no SA_RESTART */
            sigaction(SIGUSR1, &sa, NULL);
        }
        close(ready[0]);
        if (write(ready[1], "r", 1) != 1) {
            _exit(2);
        }
        close(ready[1]);
        _exit(counter_add(c, 1) == 0 ? 0 : 1);
    }
    close(ready[1]);
    if (pid != -1) {
        while (read(ready[0], &x, 1) == -1 && errno == EINTR) {
        }
    }
    close(ready[0]);
    return pid;
}

/* Wait up to ms milliseconds for pid to end. Returns its exit status, or
 * -1 if it did not end in time (then it is killed) or did not exit. */
static int exit_status_within(pid_t pid, long ms) {
    int status;
    if (ended_within_status(pid, ms, &status)) {
        return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
    }
    kill(pid, SIGKILL);
    waitpid(pid, NULL, 0);
    return -1;
}

static void test_counter_add_waits_while_another_process_holds_the_lock(void) {
    struct counter *c = counter_create();
    pid_t pid;
    long seen;
    int child_status;
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(sem_wait(&c->lock)); /* this process takes the lock */
    ASSERT_SYSCALL(pid = start_one_adder(c, NULL));
    sleep_ms(80);
    seen = c->value; /* the child must still be waiting for the lock */
    ASSERT_SYSCALL(sem_post(&c->lock));
    /* Releasing the lock must wake the child even though it is another
     * process: that is what pshared = 1 is for. */
    child_status = exit_status_within(pid, 4000);
    ASSERT_EQ_INT(0, seen);
    /* -1: the child did not exit within 4 s after sem_post (still
     * waiting in sem_wait? is the semaphore process-shared?) or it was
     * killed by a signal. */
    ASSERT_EQ_INT(0, child_status);
    ASSERT_EQ_INT(1, c->value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void on_usr1(int sig) {
    (void)sig;
}

static void test_counter_add_retries_when_a_signal_interrupts_the_wait(void) {
    struct counter *c = counter_create();
    pid_t pid;
    int child_status;
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(sem_wait(&c->lock)); /* this process takes the lock */
    ASSERT_SYSCALL(pid = start_one_adder(c, on_usr1));
    sleep_ms(50);
    /* The child is waiting in sem_wait: the signal makes it fail with
     * EINTR. counter_add must wait again, not give up. */
    kill(pid, SIGUSR1);
    sleep_ms(50);
    ASSERT_SYSCALL(sem_post(&c->lock));
    child_status = exit_status_within(pid, 4000);
    /* 1: counter_add returned -1. -1: the child did not exit within 4 s
     * after sem_post (still waiting in sem_wait? is the semaphore
     * process-shared?) or it was killed by a signal. */
    ASSERT_EQ_INT(0, child_status);
    ASSERT_EQ_INT(1, c->value);
    ASSERT_SYSCALL(counter_destroy(c));
}

static void use_some_stack(void) {
    volatile char space[64 * 1024];
    space[0] = 0;
    space[sizeof space - 1] = 0;
}

/* The child in the test below ends with this status when the test itself
 * could not be set up (not the code under test's fault). */
#define SETUP_FAILED 125

/* What counter_create() did when no new memory mapping could be made. */
struct create_result {
    struct counter *returned;
    int saved_errno;
    char fd_leak[200];  /* "<fd> -> <target>" of a descriptor it left open, or "" */
    int memory_leaked;  /* LeakSanitizer found leaked heap memory (make sanitize) */
};

/* In the child: note the first descriptor open now that was not in before. */
static void find_fd_leak(const unsigned char *before, char *out, size_t size) {
    unsigned char after[128];
    int fd;
    ladder_open_fds(after);
    for (fd = 0; fd < 1024; ++fd) {
        if ((after[fd / 8] & (1u << (fd % 8))) && !(before[fd / 8] & (1u << (fd % 8)))) {
            char link[64], target[150];
            ssize_t n;
            snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
            n = readlink(link, target, sizeof target - 1);
            target[n > 0 ? n : 0] = '\0';
            snprintf(out, size, "%d -> %s", fd, target);
            return;
        }
    }
}

/* What happened to the child when it never sent back the result. */
static void describe_unreturned(int status, char *out, size_t size) {
    if (WIFSIGNALED(status)) {
        snprintf(out, size, "killed by %s (is mmap's result compared with MAP_FAILED?)",
                 ladder_signal_name(WTERMSIG(status)));
    } else if (WIFEXITED(status) && WEXITSTATUS(status) == SETUP_FAILED) {
        snprintf(out, size, "the test could not lower RLIMIT_AS (status %d)", SETUP_FAILED);
    } else {
        /* A sanitizer that finds a problem while mmap fails cannot map
         * memory for its report either, so it ends the process early. */
        snprintf(out, size,
                 "ended with status %d before returning: exit() called, or a sanitizer stopped "
                 "it (is mmap's result compared with MAP_FAILED?)",
                 WEXITSTATUS(status));
    }
}

static void test_counter_create_returns_null_when_mmap_fails(void) {
    /* The child lowers the limit and calls counter_create(), so that if the
     * call crashes, this process still has the memory to report it. */
    struct create_result result;
    char what_happened[160] = "returned";
    int fds[2], status;
    ssize_t got;
    pid_t pid;
    memset(&result, 0, sizeof result);
    ASSERT_SYSCALL(pipe(fds));
    fflush(NULL); /* or the child would print this process's pending output again */
    ASSERT_SYSCALL(pid = fork());
    if (pid == 0) {
        struct rlimit old, none;
        unsigned char before[128];
        close(fds[0]);
        use_some_stack(); /* so the stack need not grow while the limit is low */
        ladder_open_fds(before);
        if (getrlimit(RLIMIT_AS, &old) == -1) {
            _exit(SETUP_FAILED);
        }
        none = old;
        none.rlim_cur = 0; /* no new memory mapping can be made */
        if (setrlimit(RLIMIT_AS, &none) == -1) {
            _exit(SETUP_FAILED);
        }
        errno = 0;
        result.returned = counter_create();
        result.saved_errno = errno;
        setrlimit(RLIMIT_AS, &old);
        find_fd_leak(before, result.fd_leak, sizeof result.fd_leak);
#ifdef LADDER_ASAN
        result.memory_leaked = __lsan_do_recoverable_leak_check();
#endif
        fflush(NULL); /* keep anything counter_create() printed */
        if (write(fds[1], &result, sizeof result) != (ssize_t)sizeof result) {
            _exit(SETUP_FAILED);
        }
        _exit(0);
    }
    close(fds[1]);
    while ((got = read(fds[0], &result, sizeof result)) == -1 && errno == EINTR) {
    }
    close(fds[0]);
    ASSERT_SYSCALL(waitpid(pid, &status, 0));
    if (got != (ssize_t)sizeof result) {
        describe_unreturned(status, what_happened, sizeof what_happened);
    }
    ASSERT_EQ_STR("returned", what_happened);
    ASSERT_NULL(result.returned);
    ASSERT_EQ_ERRNO(ENOMEM, result.saved_errno);
    /* The harness checks for leaks in this process only: pass on the child's. */
    if (result.fd_leak[0] != '\0') {
        ladder_warn("fd-leak", result.fd_leak);
    }
    if (result.memory_leaked) {
        ladder_warn("memory-leak", "see the LeakSanitizer report");
    }
}

static void test_counter_destroy_unmaps_the_counter(void) {
    struct counter *c = counter_create();
    ASSERT_NOT_NULL(c);
    ASSERT_SYSCALL(counter_destroy(c));
    /* msync fails with ENOMEM on an address that is no longer mapped. */
    ASSERT_ERRNO(msync(c, sizeof *c, MS_ASYNC), ENOMEM);
}

int main(void) {
    RUN_TEST(test_creates_a_counter_at_zero_with_a_free_lock,
             "creates a counter at 0 with a free lock");
    RUN_TEST(test_the_counter_lives_in_a_shared_mapping,
             "the counter lives in a shared mapping");
    RUN_TEST(test_adds_and_subtracts_in_one_process, "adds and subtracts in one process");
    RUN_TEST(test_the_parent_sees_what_a_child_added, "the parent sees what a child added");
    RUN_TEST(test_concurrent_children_lose_no_update,
             "4 children adding 2000 times each lose no update");
    RUN_TEST(test_children_adding_and_subtracting_cancel_out,
             "children adding and subtracting at the same time cancel out");
    RUN_TEST(test_counter_add_waits_while_another_process_holds_the_lock,
             "counter_add waits while another process holds the lock");
    RUN_TEST(test_counter_add_retries_when_a_signal_interrupts_the_wait,
             "counter_add waits again when a signal interrupts sem_wait");
    RUN_TEST(test_counter_create_returns_null_when_mmap_fails,
             "counter_create returns NULL with errno ENOMEM when mmap fails");
    RUN_TEST(test_counter_destroy_unmaps_the_counter, "counter_destroy unmaps the counter");
    return ladder_done();
}
