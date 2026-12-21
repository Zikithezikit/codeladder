#include "ladder.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "reap_children.h"

/*
 * run_children, called so that only the test's own process comes back. A
 * child that returns from it (instead of ending with _exit) leaves a mark
 * for the parent's assertions and stops at once, before it can run the
 * rest of the test as a second copy.
 */
static int checked_run_children(int n, int (*work)(int index), int codes[]) {
    pid_t me = getpid();
    int r = run_children(n, work, codes);
    if (getpid() != me) {
        int fd = open("escaped-child", O_WRONLY | O_CREAT, 0644);
        if (fd != -1) {
            close(fd);
        }
        _exit(0);
    }
    return r;
}

static void pause_1ms(void) {
    struct timespec pause = {0, 1000 * 1000};
    nanosleep(&pause, NULL);
}

static int return_42(int index) {
    (void)index;
    return 42;
}

static int seven_times_index_plus_1(int index) {
    return index * 7 + 1;
}

static void test_runs_one_child(void) {
    int codes[2] = {-1, -1};
    int r = checked_run_children(1, return_42, codes);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(42, codes[0]);
    ASSERT_EQ_INT(-1, codes[1]);
    ASSERT_ERRNO(access("escaped-child", F_OK), ENOENT);
}

static void test_stores_each_childs_code_at_its_index(void) {
    int codes[7] = {-1, -1, -1, -1, -1, -1, -1}, i;
    int r = checked_run_children(6, seven_times_index_plus_1, codes);
    ASSERT_EQ_INT(0, r);
    for (i = 0; i < 6; ++i) {
        ASSERT_EQ_INT(i * 7 + 1, codes[i]);
    }
    ASSERT_EQ_INT(-1, codes[6]);
    /* Every child was waited for: no zombies left. */
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

/* Append one byte to calls.txt for every call, whichever process makes it. */
static int count_the_call(int index) {
    int fd = open("calls.txt", O_WRONLY | O_CREAT | O_APPEND, 0644), ok;
    if (fd == -1) {
        return 99;
    }
    ok = write(fd, "x", 1) == 1;
    close(fd);
    return ok ? index : 99;
}

static void test_calls_work_once_in_each_child(void) {
    int codes[4] = {-1, -1, -1, -1}, i;
    int r = checked_run_children(4, count_the_call, codes);
    ASSERT_EQ_INT(0, r);
    for (i = 0; i < 4; ++i) {
        ASSERT_EQ_INT(i, codes[i]);
    }
    /* One byte per child: work ran once in each child and never in the parent. */
    ASSERT_FILE_EQ("calls.txt", "xxxx");
}

static void test_children_do_not_flush_the_parents_stdio_buffers(void) {
    int codes[3] = {-1, -1, -1}, r;
    FILE *log = fopen("log.txt", "w");
    ASSERT_NOT_NULL(log);
    /* This text sits in log's buffer; every child gets a copy of the buffer. */
    fputs("written once\n", log);
    r = checked_run_children(3, return_42, codes);
    fclose(log);
    ASSERT_EQ_INT(0, r);
    ASSERT_FILE_EQ("log.txt", "written once\n");
}

static int die_by_signal(int index) {
    if (index == 1) {
        raise(SIGKILL);
    }
    if (index == 2) {
        raise(SIGTERM);
    }
    return index;
}

static void test_reports_children_killed_by_signals(void) {
    int codes[3] = {-1, -1, -1};
    int r = checked_run_children(3, die_by_signal, codes);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(0, codes[0]);
    ASSERT_EQ_INT(128 + SIGKILL, codes[1]);
    ASSERT_EQ_INT(128 + SIGTERM, codes[2]);
}

/* A pipe all children inherit. The last child writes one byte for each
 * of the others, which wait for their byte. That only works if they all
 * run at the same time. */
#define TOGETHER 3
static int go[2];

static int wait_for_the_last_child(int index) {
    struct pollfd p;
    char c;
    if (index == TOGETHER - 1) {
        char bytes[TOGETHER] = {0};
        return write(go[1], bytes, TOGETHER - 1) == TOGETHER - 1 ? 0 : 98;
    }
    p.fd = go[0];
    p.events = POLLIN;
    /* Give up after 3 seconds: the last child was never started. */
    if (poll(&p, 1, 3000) != 1 || read(go[0], &c, 1) != 1) {
        return 99;
    }
    return 0;
}

static void test_runs_all_children_at_the_same_time(void) {
    int codes[TOGETHER] = {-1, -1, -1}, i, r;
    ASSERT_SYSCALL(pipe(go));
    r = checked_run_children(TOGETHER, wait_for_the_last_child, codes);
    close(go[0]);
    close(go[1]);
    ASSERT_EQ_INT(0, r);
    /* 99 means that child waited in vain for the last one to start. */
    for (i = 0; i < TOGETHER; ++i) {
        ASSERT_EQ_INT(0, codes[i]);
    }
}

/* Child 1 ends at once. Child 0 keeps running until child 1 has been
 * waited for (until /proc/<pid> of child 1 is gone), so the parent must
 * reap child 1 while child 0 still runs. */
static int wait_until_sibling_is_reaped(int index) {
    char path[64], *text;
    double deadline = ladder_now() + 3.0;
    if (index == 1) {
        snprintf(path, sizeof path, "%d", (int)getpid());
        ladder_write_file("pid-1.tmp", path);
        rename("pid-1.tmp", "pid-1");
        return 11;
    }
    while ((text = ladder_read_file("pid-1", NULL)) == NULL) {
        if (ladder_now() > deadline) {
            return 98;
        }
        pause_1ms();
    }
    snprintf(path, sizeof path, "/proc/%d", atoi(text));
    free(text);
    /* A child that ended but was not waited for (a zombie) is still in /proc. */
    while (access(path, F_OK) == 0) {
        if (ladder_now() > deadline) {
            return 99;
        }
        pause_1ms();
    }
    return 10;
}

static void test_reaps_each_child_as_soon_as_it_ends(void) {
    int codes[2] = {-1, -1};
    int r = checked_run_children(2, wait_until_sibling_is_reaped, codes);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(11, codes[1]);
    /* 99 means child 1 stayed a zombie while the parent waited for child 0. */
    ASSERT_EQ_INT(10, codes[0]);
}

/* The state letter of the parent process in /proc/<ppid>/stat: 'S' while
 * it sleeps (in waitpid), 'R' while it runs. '?' if it cannot be read. */
static int parent_state(void) {
    char path[64], *text, *end;
    int state = '?';
    snprintf(path, sizeof path, "/proc/%d/stat", (int)getppid());
    text = ladder_read_file(path, NULL);
    if (text == NULL) {
        return '?';
    }
    /* "pid (name) S ...": the name may contain spaces, so find its end. */
    end = strrchr(text, ')');
    if (end != NULL && end[1] == ' ' && end[2] != '\0') {
        state = end[2];
    }
    free(text);
    return state;
}

static volatile sig_atomic_t interruptions;

/* In the parent: count the signal, then let all children end. */
static void on_usr1(int sig) {
    char bytes[TOGETHER] = {0};
    ssize_t ignored = write(go[1], bytes, TOGETHER);
    (void)ignored;
    (void)sig;
    interruptions++;
}

/* The last child waits until the parent sleeps in waitpid, then sends it
 * SIGUSR1. No child ends before the parent's handler has run (each waits
 * for a byte the handler writes), so the parent's waitpid has no child to
 * return and must fail with EINTR. */
static int interrupt_the_parent(int index) {
    double deadline = ladder_now() + 3.0;
    struct pollfd p;
    char c;
    if (index == TOGETHER - 1) {
        while (parent_state() != 'S') {
            if (ladder_now() > deadline) {
                return 97; /* the parent never went to sleep */
            }
            pause_1ms();
        }
        if (kill(getppid(), SIGUSR1) == -1) {
            return 98;
        }
    }
    p.fd = go[0];
    p.events = POLLIN;
    if (poll(&p, 1, 3000) != 1 || read(go[0], &c, 1) != 1) {
        return 99;
    }
    return index;
}

static void test_keeps_waiting_when_interrupted_by_a_signal(void) {
    int codes[TOGETHER] = {-1, -1, -1}, r, unreaped = 0;
    struct sigaction sa;

    /* Installed without SA_RESTART: the signal makes a blocked waitpid
     * fail with EINTR instead of restarting it. */
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_usr1;
    sigemptyset(&sa.sa_mask);
    sa.sa_flags = 0;
    ASSERT_SYSCALL(sigaction(SIGUSR1, &sa, NULL));
    ASSERT_SYSCALL(pipe(go));

    r = checked_run_children(TOGETHER, interrupt_the_parent, codes);

    /* Gave up on EINTR: collect the children here so they do not linger. */
    while (waitpid(-1, NULL, 0) > 0 || errno == EINTR) {
        ++unreaped;
    }
    close(go[0]);
    close(go[1]);
    /* 0: the parent never slept in waitpid, so it was not interrupted. */
    ASSERT_EQ_INT(1, interruptions);
    /* Not 0: run_children gave up when waitpid failed with EINTR. */
    ASSERT_EQ_INT(0, unreaped);
    ASSERT_EQ_INT(0, r);
    ASSERT_EQ_INT(0, codes[0]);
    ASSERT_EQ_INT(1, codes[1]);
    ASSERT_EQ_INT(2, codes[2]);
}

static void test_does_nothing_for_zero_children(void) {
    int codes[1] = {-1};
    ASSERT_EQ_INT(0, checked_run_children(0, return_42, codes));
    ASSERT_EQ_INT(-1, codes[0]);
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

static void test_fails_with_eagain_when_fork_fails(void) {
    struct rlimit limit;
    int codes[3] = {-1, -1, -1};
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    /* At most 1 process for this user, who already has more: fork fails. */
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &limit));
    limit.rlim_cur = 1;
    ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
    ASSERT_ERRNO(checked_run_children(3, return_42, codes), EAGAIN);
    ASSERT_ERRNO(waitpid(-1, NULL, WNOHANG), ECHILD);
}

/* How many tasks (processes and threads) the real user ID of this process
 * has, as RLIMIT_NPROC counts them. -1 if /proc cannot be read. */
static int count_my_tasks(void) {
    DIR *proc = opendir("/proc");
    struct dirent *ent;
    unsigned int me = (unsigned int)getuid();
    int total = 0;
    if (proc == NULL) {
        return -1;
    }
    while ((ent = readdir(proc)) != NULL) {
        char path[300], line[256];
        unsigned int uid = 0;
        int threads = 0, have_uid = 0;
        FILE *f;
        if (ent->d_name[0] < '0' || ent->d_name[0] > '9') {
            continue;
        }
        snprintf(path, sizeof path, "/proc/%s/status", ent->d_name);
        f = fopen(path, "r");
        if (f == NULL) {
            continue; /* it just ended */
        }
        while (fgets(line, sizeof line, f) != NULL) {
            if (sscanf(line, "Uid: %u", &uid) == 1) {
                have_uid = 1;
            } else {
                sscanf(line, "Threads: %d", &threads);
            }
        }
        fclose(f);
        if (have_uid && uid == me) {
            total += threads;
        }
    }
    closedir(proc);
    return total;
}

/* Leave a mark that child index ran, then exit with 42. */
static int mark_and_return_42(int index) {
    char name[32];
    int fd;
    snprintf(name, sizeof name, "ran-%d", index);
    fd = open(name, O_WRONLY | O_CREAT, 0644);
    if (fd != -1) {
        close(fd);
    }
    return 42;
}

static void test_waits_for_started_children_when_a_later_fork_fails(void) {
    struct rlimit old, limit;
    int codes[5], attempt, i, r = 0, saved = 0, started = 0, left_over;
    if (geteuid() == 0) {
        return; /* root ignores RLIMIT_NPROC: nothing to test */
    }
    ASSERT_SYSCALL(getrlimit(RLIMIT_NPROC, &old));
    /* Allow exactly 2 more processes for this user, so that the first 2
     * forks work and the third fails. Other programs of the same user may
     * start or end meanwhile, so try again until some but not all of the
     * children could be started. */
    for (attempt = 0; attempt < 20; ++attempt) {
        int tasks = count_my_tasks();
        char name[32];
        if (tasks <= 0) {
            return; /* no /proc: cannot set up this test */
        }
        for (i = 0; i < 5; ++i) {
            codes[i] = -1;
        }
        limit = old;
        limit.rlim_cur = (rlim_t)tasks + 2;
        if (limit.rlim_max != RLIM_INFINITY && limit.rlim_cur > limit.rlim_max) {
            return;
        }
        ASSERT_SYSCALL(setrlimit(RLIMIT_NPROC, &limit));
        errno = 0;
        r = checked_run_children(5, mark_and_return_42, codes);
        saved = errno;
        setrlimit(RLIMIT_NPROC, &old);

        /* Every child should have been waited for already. */
        left_over = 0;
        while (waitpid(-1, NULL, 0) > 0 || errno == EINTR) {
            ++left_over;
        }
        ASSERT_EQ_INT(0, left_over);

        started = 0;
        for (i = 0; i < 5; ++i) {
            snprintf(name, sizeof name, "ran-%d", i);
            if (unlink(name) == 0) {
                ++started;
            }
        }
        if (started >= 1 && started < 5) {
            break;
        }
        /* Not the case this test is after, but the result must still fit
         * what happened: all 5 started, or the very first fork failed. */
        if (started == 5) {
            ASSERT_EQ_INT(0, r);
        } else {
            ASSERT_EQ_INT(-1, r);
            ASSERT_EQ_INT(EAGAIN, saved);
        }
        for (i = 0; i < 5; ++i) {
            ASSERT_EQ_INT(started == 5 ? 42 : -1, codes[i]);
        }
    }
    if (attempt == 20) {
        return; /* too many other processes coming and going */
    }
    ASSERT_EQ_INT(-1, r);
    ASSERT_EQ_INT(EAGAIN, saved);
    for (i = 0; i < 5; ++i) {
        ASSERT_EQ_INT(i < started ? 42 : -1, codes[i]);
    }
}

int main(void) {
    RUN_TEST(test_runs_one_child, "runs one child and collects its exit code");
    RUN_TEST(test_stores_each_childs_code_at_its_index,
             "stores each child's exit code at its index and leaves no zombies");
    RUN_TEST(test_calls_work_once_in_each_child,
             "calls work(i) once in each child and never in the parent");
    RUN_TEST(test_children_do_not_flush_the_parents_stdio_buffers,
             "children end with _exit, without flushing the parent's stdio buffers");
    RUN_TEST(test_reports_children_killed_by_signals,
             "reports 128 + the signal number for children killed by signals");
    RUN_TEST(test_runs_all_children_at_the_same_time,
             "starts all children before waiting for any");
    RUN_TEST(test_reaps_each_child_as_soon_as_it_ends,
             "reaps each child as soon as it ends, not in the order they were started");
    RUN_TEST(test_keeps_waiting_when_interrupted_by_a_signal,
             "keeps waiting when waitpid is interrupted (EINTR)");
    RUN_TEST(test_does_nothing_for_zero_children, "does nothing for zero children");
    RUN_TEST(test_fails_with_eagain_when_fork_fails, "fails with EAGAIN when fork fails");
    RUN_TEST(test_waits_for_started_children_when_a_later_fork_fails,
             "still waits for the children it started when a later fork fails");
    return ladder_done();
}
