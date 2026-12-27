/*
 * clmux: the CodeLadder console multiplexer. It owns the guest console
 * (hvc0, started by /etc/inittab) and carries, as lines on it, the test
 * jobs (RUN/PING, run by /etc/codeladder/run-job), an interactive shell
 * on a pseudo-terminal, files put into the learner's folders and reports
 * of a watched file's changes. The protocol is in docs/ARCHITECTURE.md,
 * "The console protocol".
 *
 *   clmux           as root on the console
 *   clmux --test    on any tty, as the current user: the home folder is
 *                   $CLMUX_HOME, the job script $CLMUX_RUN_JOB, PUT archives
 *                   are read from $CLMUX_TMP (default /tmp); the processes
 *                   paused around a job are those of the shell's session
 *                   (tools/test_clmux.py)
 */
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <grp.h>
#include <poll.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <time.h>
#include <unistd.h>

#define PROTOCOL_VERSION 2     /* CLVERSION: the page checks it */
#define LEARNER_UID 1001
#define LEARNER_GID 1001
#define OUT_LIMIT (256 * 1024) /* stop reading the shell and the job above this */
#define TOUT_CHUNK 3072        /* raw shell bytes per CLTOUT frame */
#define MAX_FILE 200000        /* CLFILE content limit (MAX_CODE_LENGTH) */
#define MAX_LINE 65536         /* longest command line read from the console */
#define MAX_QUEUED 256         /* commands held while a job or PUT runs */
#define MAX_PROCS 4096
#define FG_POLL_MS 500
#define HUP_GRACE_MS 1000      /* SIGHUP, then SIGKILL this much later */
#define EXIT_DRAIN_MS 200      /* shell output still read after it exits */
#define JOB_DRAIN_MS 1000      /* job output still read after run-job exits */
#define JOB_DRAIN_BYTES (128 * 1024) /* and at most this much of it: more than
                                      * the job's terminal can hold */
#define LEASE_RETRY_MS 250     /* a watched file open for writing: try again */
#define LEASE_WAIT_MS 5000     /* then send it anyway (see "watching") */
#define PUT_RECORDS 128        /* files whose last PUT is remembered */

static int test_mode;
static const char *home = "/home/learner";
static const char *run_job = "/etc/codeladder/run-job";
static const char *inbox = "/tmp";
static pid_t self_pid;
static int sig_pipe[2];
static int inotify_fd = -1;

/* ---------------------------------------------------------------- output */

static char *out;
static size_t out_off, out_len, out_cap;

static size_t out_queued(void) { return out_len - out_off; }

static char *out_grow(size_t n)
{
    if (out_off && out_off == out_len)
        out_off = out_len = 0;
    if (out_len + n > out_cap) {
        if (out_off) {
            memmove(out, out + out_off, out_len - out_off);
            out_len -= out_off;
            out_off = 0;
        }
        while (out_len + n > out_cap)
            out_cap = out_cap ? out_cap * 2 : 65536;
        if (!(out = realloc(out, out_cap)))
            _exit(1);
    }
    char *p = out + out_len;
    out_len += n;
    return p;
}

static void out_put(const void *p, size_t n) { memcpy(out_grow(n), p, n); }

static void frame(const char *fmt, ...)
{
    char b[600];
    va_list ap;
    va_start(ap, fmt);
    int n = vsnprintf(b + 1, sizeof b - 2, fmt, ap);
    va_end(ap);
    if (n < 0)
        return;
    if (n > (int)sizeof b - 3)
        n = sizeof b - 3;
    b[0] = 0x1e;
    b[n + 1] = '\n';
    out_put(b, n + 2);
}

static const char B64[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/* <RS><head><base64 of p>\n */
static void frame_b64(const char *head, const unsigned char *p, size_t n)
{
    size_t h = strlen(head);
    char *o = out_grow(1 + h + (n + 2) / 3 * 4 + 1);
    *o++ = 0x1e;
    memcpy(o, head, h);
    o += h;
    for (size_t i = 0; i < n; i += 3) {
        unsigned v = p[i] << 16 | (i + 1 < n ? p[i + 1] << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
        *o++ = B64[v >> 18 & 63];
        *o++ = B64[v >> 12 & 63];
        *o++ = i + 1 < n ? B64[v >> 6 & 63] : '=';
        *o++ = i + 2 < n ? B64[v & 63] : '=';
    }
    *o = '\n';
}

/* Decodes s in place; returns the length, or -1 if it is not base64. */
static long b64_decode(char *s)
{
    unsigned char *o = (unsigned char *)s;
    unsigned v = 0;
    int bits = 0;
    size_t len = strlen(s);
    if (len % 4)
        return -1;
    for (size_t i = 0; i < len; i++) {
        const char *c = strchr(B64, s[i]);
        if (s[i] == '=') {
            if (i + 2 < len || (i + 1 < len && s[i + 1] != '='))
                return -1;
            break;
        }
        if (!c || !s[i])
            return -1;
        v = v << 6 | (unsigned)(c - B64);
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            *o++ = v >> bits & 255;
        }
    }
    return (long)(o - (unsigned char *)s);
}

/* ----------------------------------------------------------------- utils */

static long long now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000LL + t.tv_nsec / 1000000;
}

static void sleep_ms(int ms)
{
    struct timespec t = {0, ms * 1000000L};
    nanosleep(&t, NULL);
}

/* A file or folder name of the learner's: no paths, no dot names. */
static int safe_name(const char *s)
{
    if (!s || !*s || *s == '.' || strlen(s) > 128)
        return 0;
    for (; *s; s++)
        if (!((*s >= 'a' && *s <= 'z') || (*s >= 'A' && *s <= 'Z') ||
              (*s >= '0' && *s <= '9') || *s == '.' || *s == '_' || *s == '-'))
            return 0;
    return 1;
}

static void set_nonblock(int fd) { fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK); }

/* Reads the start of /proc/<pid>/<what> into b, NUL-terminated. */
static int read_proc_file(pid_t pid, const char *what, char *b, size_t size)
{
    char path[64];
    snprintf(path, sizeof path, "/proc/%d/%s", (int)pid, what);
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    ssize_t n = fd >= 0 ? read(fd, b, size - 1) : -1;
    if (fd >= 0)
        close(fd);
    b[n > 0 ? n : 0] = 0;
    return n > 0 ? 0 : -1;
}

struct proc {
    pid_t pid, ppid, pgrp, sid;
    char state;
};

static int read_proc(pid_t pid, struct proc *p)
{
    char b[512], *r;
    int ppid, pgrp, sid;
    if (read_proc_file(pid, "stat", b, sizeof b) || !(r = strrchr(b, ')')) ||
        sscanf(r + 2, "%c %d %d %d", &p->state, &ppid, &pgrp, &sid) != 4)
        return -1;
    p->pid = pid;
    p->ppid = ppid;
    p->pgrp = pgrp;
    p->sid = sid;
    return 0;
}

static int real_uid(pid_t pid)
{
    char b[1024], *u;
    if (read_proc_file(pid, "status", b, sizeof b) || !(u = strstr(b, "\nUid:")))
        return -1;
    return atoi(u + 5);
}

static struct proc procs[MAX_PROCS];

static int scan_procs(void)
{
    DIR *d = opendir("/proc");
    struct dirent *e;
    int n = 0;
    if (!d)
        return 0;
    while ((e = readdir(d)) && n < MAX_PROCS) {
        pid_t pid = atoi(e->d_name);
        if (pid > 0 && pid != self_pid && read_proc(pid, &procs[n]) == 0)
            n++;
    }
    closedir(d);
    return n;
}

static void signal_session(pid_t sid, int sig)
{
    int n = scan_procs();
    for (int i = 0; i < n; i++)
        if (procs[i].sid == sid)
            kill(procs[i].pid, sig);
}

/* A pseudo-terminal: returns the master (non-blocking), *slave its other end. */
static int open_pty(int *slave, int raw_output)
{
    int m = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
    char name[64];
    if (m < 0)
        return -1;
    if (grantpt(m) || unlockpt(m) || ptsname_r(m, name, sizeof name) ||
        (*slave = open(name, O_RDWR | O_NOCTTY | O_CLOEXEC)) < 0) {
        close(m);
        return -1;
    }
    if (raw_output) {
        struct termios t;
        tcgetattr(*slave, &t);
        t.c_oflag &= ~OPOST;
        tcsetattr(*slave, TCSANOW, &t);
    }
    set_nonblock(m);
    return m;
}

/* In a child: a new session with the slave as controlling terminal and stdio. */
static void child_on_tty(int slave)
{
    sigset_t none;
    signal(SIGCHLD, SIG_DFL);
    signal(SIGPIPE, SIG_DFL);
    signal(SIGIO, SIG_DFL);
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
    setsid();
    ioctl(slave, TIOCSCTTY, 0);
    dup2(slave, 0);
    dup2(slave, 1);
    dup2(slave, 2);
}

static void become_learner(void)
{
    if (test_mode)
        return;
    if (setgroups(0, NULL) || setgid(LEARNER_GID) || setuid(LEARNER_UID))
        _exit(126);
}

/* ------------------------------------------------------- learner pausing */

static pid_t shell_pid = -1; /* the current session's shell (its session id) */
static pid_t paused[MAX_PROCS];
static int npaused;

static int is_learner(const struct proc *p)
{
    if (test_mode)
        return shell_pid > 0 && p->sid == shell_pid;
    return real_uid(p->pid) == LEARNER_UID;
}

static int was_paused(pid_t pid)
{
    for (int i = 0; i < npaused; i++)
        if (paused[i] == pid)
            return 1;
    return 0;
}

/*
 * SIGSTOP every learner process, parents before their children, waiting
 * for each round to stop: a shell that saw its foreground child stop
 * before it stopped itself would report the child as "Stopped" and take
 * the terminal back. Processes the learner had already stopped stay out,
 * so resuming does not continue them.
 */
static void pause_learner(void)
{
    static char cand[MAX_PROCS];
    npaused = 0;
    for (int pass = 0; pass < 64; pass++) {
        int n = scan_procs(), first = npaused;
        for (int i = 0; i < n; i++)
            cand[i] = !strchr("TtZX", procs[i].state) && !was_paused(procs[i].pid) &&
                      is_learner(&procs[i]);
        for (int i = 0; i < n; i++) {
            int parent_waits = 0;
            for (int j = 0; j < n && cand[i]; j++)
                if (cand[j] && procs[j].pid == procs[i].ppid)
                    parent_waits = 1;
            if (cand[i] && !parent_waits && npaused < MAX_PROCS && kill(procs[i].pid, SIGSTOP) == 0)
                paused[npaused++] = procs[i].pid;
        }
        if (npaused == first)
            break;
        for (int tries = 0; tries < 100; tries++) {
            int moving = 0;
            for (int i = first; i < npaused; i++) {
                struct proc p;
                if (read_proc(paused[i], &p) == 0 && !strchr("TtZX", p.state))
                    moving = 1;
            }
            if (!moving)
                break;
            sleep_ms(2);
        }
    }
}

static void resume_learner(void)
{
    while (npaused > 0)
        kill(paused[--npaused], SIGCONT);
}

/* ------------------------------------------------------------- the shell */

static int sh_master = -1;
static int sh_master_dead, sh_exited;
static long long sh_exit_at;
static char sh_input[65536];
static size_t sh_input_len;
static int win_cols = 80, win_rows = 24;
static int fg_last;
static char fg_name[32];
static long long fg_next;
static struct {
    pid_t sid;
    long long at;
} reaps[32];

static void end_session(int report)
{
    if (shell_pid <= 0)
        return;
    signal_session(shell_pid, SIGHUP);
    signal_session(shell_pid, SIGCONT);
    for (unsigned i = 0; i < sizeof reaps / sizeof *reaps; i++)
        if (!reaps[i].sid) {
            reaps[i].sid = shell_pid;
            reaps[i].at = now_ms() + HUP_GRACE_MS;
            break;
        }
    close(sh_master);
    sh_master = -1;
    shell_pid = -1;
    sh_input_len = 0;
    if (report)
        frame("CLTEXIT");
}

static void set_winsize(void)
{
    struct winsize w = {.ws_row = win_rows, .ws_col = win_cols};
    if (sh_master >= 0)
        ioctl(sh_master, TIOCSWINSZ, &w);
}

static int start_shell(const char *dir)
{
    char cwd[4096];
    int slave;
    snprintf(cwd, sizeof cwd, "%s/%s", home, safe_name(dir) ? dir : "");
    if ((sh_master = open_pty(&slave, 0)) < 0)
        return -1;
    set_winsize();
    if (!test_mode) { /* the learner's own terminal (programs may reopen it by name) */
        (void)!fchown(slave, LEARNER_UID, LEARNER_GID);
        fchmod(slave, 0600);
    }
    pid_t pid = fork();
    if (pid == 0) {
        static char *learner_env[] = {
            "HOME=/home/learner", "USER=learner", "LOGNAME=learner", "SHELL=/bin/sh",
            "TERM=xterm", "PATH=/usr/local/bin:/usr/bin:/bin", NULL};
        extern char **environ;
        child_on_tty(slave);
        become_learner();
        if (chdir(cwd) && chdir(home))
            _exit(126);
        if (test_mode) {
            setenv("HOME", home, 1);
            setenv("TERM", "xterm", 1);
        } else {
            environ = learner_env;
        }
        execl("/bin/sh", "sh", "-l", (char *)NULL);
        _exit(127);
    }
    close(slave);
    if (pid < 0) {
        close(sh_master);
        sh_master = -1;
        return -1;
    }
    shell_pid = pid;
    sh_master_dead = sh_exited = 0;
    sh_input_len = 0;
    fg_last = 0;
    fg_name[0] = 0;
    fg_next = now_ms() + FG_POLL_MS;
    return 0;
}

static void shell_flush_input(void)
{
    ssize_t w = write(sh_master, sh_input, sh_input_len);
    if (w > 0) {
        memmove(sh_input, sh_input + w, sh_input_len - w);
        sh_input_len -= w;
    }
}

static void shell_write(const char *p, size_t n)
{
    if (sh_master < 0 || sh_master_dead)
        return;
    if (n > sizeof sh_input - sh_input_len)
        n = sizeof sh_input - sh_input_len; /* the program is not reading: drop */
    memcpy(sh_input + sh_input_len, p, n);
    sh_input_len += n;
    shell_flush_input();
}

static void shell_read(void)
{
    unsigned char b[TOUT_CHUNK];
    while (out_queued() < OUT_LIMIT) {
        ssize_t n = read(sh_master, b, sizeof b);
        if (n > 0) {
            frame_b64("CLTOUT ", b, n);
            continue;
        }
        if (n < 0 && errno == EINTR)
            continue;
        if (n == 0 || errno != EAGAIN)
            sh_master_dead = 1; /* EIO: no process has the terminal open */
        break;
    }
}

/*
 * The name of process group pg's program: its leader's or, when that has
 * ended before the others (ls in "ls | less"), that of one still there.
 */
static void group_name(pid_t pg, char *name, size_t size)
{
    if (read_proc_file(pg, "comm", name, size) == 0)
        return;
    int n = scan_procs();
    for (int i = 0; i < n; i++)
        if (procs[i].pgrp == pg && read_proc_file(procs[i].pid, "comm", name, size) == 0)
            return;
}

/* CLFG: does a program other than the shell own the terminal? */
static void check_foreground(void)
{
    pid_t pg = tcgetpgrp(sh_master);
    int fg = pg > 0 && pg != shell_pid;
    char name[32] = "";
    if (fg) {
        group_name(pg, name, sizeof name);
        for (char *c = name; *c; c++)
            if (*c == '\n')
                *c = 0;
            else if (*c <= ' ' || *c == 0x7f)
                *c = '?';
        if (!name[0])
            strcpy(name, "?");
    }
    if (fg != fg_last || strcmp(name, fg_name)) {
        if (fg)
            frame("CLFG 1 %s", name);
        else
            frame("CLFG 0");
        fg_last = fg;
        strcpy(fg_name, name);
    }
}

/* ------------------------------------------------------ what PUTs wrote */

/*
 * Every CLFILE says whether its content is exactly what the last PUT wrote
 * to that file, with no change reported since (p), or not (t: a change
 * made in the guest, or a file no PUT wrote). The page cannot tell from the text alone: the terminal may put
 * back a text the page wrote earlier, and the page does not know in which
 * order its writes and the learner's ran. clmux does.
 *
 * So a PUT's archive is read before tar runs: each regular file it puts at
 * the top of the folder is fingerprinted (64-bit FNV-1a of its content,
 * and its size). If tar ends with status 0, the fingerprints replace those
 * of earlier PUTs for the same files (put_records, the oldest dropped past
 * PUT_RECORDS); a failed PUT records nothing and drops the records of
 * its files (put_forget), and a CLFILE tagged t drops the file's record
 * (see put_tag). The archive, not the folder:
 * a write made in the guest between tar's close and clmux seeing tar end
 * is then not taken for the page's. While a PUT runs, the watch waits (as
 * during a job), so its report comes after CLPUT and is tagged against the
 * fingerprints of that PUT.
 *
 * And while a PUT runs, the learner's programs are stopped, as for a job
 * (pause_learner) but with no CLPAUSE: a PUT comes with every edit, and
 * the page shows nothing for it. Otherwise a terminal save landing before
 * tar writes the file would be overwritten with its event unread, and the
 * file then read after CLPUT would be tar's: p, and the save lost unseen.
 * A save made before the pause is reported before tar runs (start_put
 * reads the queued events first, and sends what a writer still holding
 * the file open wrote: send_unsent_file); one the pause holds back lands
 * after tar, and its report, after CLPUT, is t. Not reported: what a
 * writer holding the file open across the PUT writes after it (cat >
 * a.c, exec 3>a.c, a save stopped between its open and its close). tar
 * replaces the file, so that goes into the old one.
 *
 * The pause stops and continues the learner's programs on every PUT, so
 * a program running in the terminal can see it: calls that are never
 * restarted after a stop (sigtimedwait, epoll_wait, semop; see signal(7))
 * return EINTR, and a parent gets SIGCHLD with CLD_STOPPED and
 * CLD_CONTINUED for its children.
 */
struct put_record {
    char dir[130], name[130];
    unsigned long long hash;
    long long size;           /* -1: over MAX_FILE (the record is dropped) */
    unsigned long long seq;   /* 0: unused; the oldest has the lowest */
};
static struct put_record put_records[PUT_RECORDS];
static struct put_record put_pending[PUT_RECORDS]; /* the running PUT's files */
static int put_pending_n, put_pending_all; /* all: forget the whole folder */
static unsigned long long put_seq;

static unsigned long long fnv1a(const unsigned char *p, size_t n)
{
    unsigned long long h = 0xcbf29ce484222325ULL;
    for (size_t i = 0; i < n; i++) {
        h ^= p[i];
        h *= 0x100000001b3ULL;
    }
    return h;
}

static struct put_record *put_record_of(const char *dir, const char *name)
{
    for (int i = 0; i < PUT_RECORDS; i++)
        if (put_records[i].seq && !strcmp(put_records[i].dir, dir) &&
            !strcmp(put_records[i].name, name))
            return &put_records[i];
    return NULL;
}

/* The PUT ended with status 0: its files are what it wrote. */
static void put_commit(const char *dir)
{
    if (put_pending_all)
        for (int i = 0; i < PUT_RECORDS; i++)
            if (put_records[i].seq && !strcmp(put_records[i].dir, dir))
                put_records[i].seq = 0;
    for (int k = 0; k < put_pending_n; k++) {
        struct put_record *in = &put_pending[k], *r = put_record_of(in->dir, in->name);
        if (in->size < 0) {
            if (r)
                r->seq = 0;
            continue;
        }
        if (!r) {
            r = &put_records[0];
            for (int i = 1; i < PUT_RECORDS && r->seq; i++)
                if (!put_records[i].seq || put_records[i].seq < r->seq)
                    r = &put_records[i];
        }
        *r = *in;
        r->seq = ++put_seq;
    }
    put_pending_n = put_pending_all = 0;
}

/*
 * The PUT failed: tar may have written some of its files before it did, so
 * their records (all of the folder's, if the archive was not read whole)
 * no longer say what the guest has. Kept, a terminal putting back the
 * older write would be taken for the page's last write.
 */
static void put_forget(const char *dir)
{
    for (int i = 0; i < PUT_RECORDS; i++) {
        struct put_record *r = &put_records[i];
        int in = put_pending_all;
        if (!r->seq || strcmp(r->dir, dir))
            continue;
        for (int k = 0; k < put_pending_n && !in; k++)
            in = !strcmp(put_pending[k].name, r->name);
        if (in)
            r->seq = 0;
    }
    put_pending_n = put_pending_all = 0;
}

/*
 * 'p' if dir/name holds exactly what the last PUT wrote there, and no
 * change was reported since; else 't'. Sending a 't' drops the record:
 * the page has been told the file moved on from its write (it may take
 * the change without writing), so the terminal putting back that write
 * later (vi's undo, cp) is a change too, not the page's write.
 */
static char put_tag(const char *dir, const char *name, const unsigned char *p, size_t n)
{
    struct put_record *r = put_record_of(dir, name);
    if (r && r->size == (long long)n && r->hash == fnv1a(p, n))
        return 'p';
    if (r)
        r->seq = 0;
    return 't';
}

static unsigned char file_buf[MAX_FILE + 1]; /* a file's content, read whole */

/* Octal field of a tar header; -1 if it is not one. */
static long long tar_octal(const unsigned char *f, int len)
{
    long long v = 0;
    int i = 0, digits = 0;
    while (i < len && f[i] == ' ')
        i++;
    for (; i < len && f[i] >= '0' && f[i] <= '7'; i++, digits++)
        v = v * 8 + (f[i] - '0');
    return digits && v >= 0 ? v : -1;
}

/*
 * Fingerprint the regular files at the top of the archive in fd (ustar,
 * as the page writes it: src/vm/tar.js) into put_pending. An archive this
 * cannot read whole (pax or GNU long names, a bad header) forgets every
 * record of the folder instead, so that nothing it wrote is taken for an
 * older write.
 */
static void put_fingerprint(int fd, const char *dir)
{
    unsigned char h[512];
    off_t off = 0;
    put_pending_n = put_pending_all = 0;
    for (;;) {
        ssize_t r = pread(fd, h, sizeof h, off);
        if (r != (ssize_t)sizeof h) {
            if (r) /* not a file (a pipe), or cut: what it writes is unknown */
                put_pending_all = 1;
            break;
        }
        int zero = 1;
        for (size_t i = 0; i < sizeof h && zero; i++)
            zero = !h[i];
        if (zero)
            break;
        long long size = tar_octal(h + 124, 12);
        char type = h[156];
        if (size < 0 || (type && strchr("xgLK", type))) {
            put_pending_all = 1;
            break;
        }
        off_t data = off + 512;
        off = data + (size + 511) / 512 * 512;
        if (type != '0' && type != 0 && type != '7')
            continue;
        char name[101];
        memcpy(name, h, 100);
        name[100] = 0;
        if (h[345] || !safe_name(name))
            continue; /* in a subfolder (or a name never watched) */
        struct put_record *in = NULL;
        for (int k = 0; k < put_pending_n && !in; k++)
            if (!strcmp(put_pending[k].name, name))
                in = &put_pending[k]; /* a later copy: tar keeps the last */
        if (!in) {
            if (put_pending_n == PUT_RECORDS) {
                put_pending_all = 1;
                continue;
            }
            in = &put_pending[put_pending_n++];
        }
        snprintf(in->dir, sizeof in->dir, "%s", dir);
        snprintf(in->name, sizeof in->name, "%s", name);
        in->size = -1;
        if (size <= MAX_FILE && pread(fd, file_buf, size, data) == size) {
            in->size = size;
            in->hash = fnv1a(file_buf, size);
        }
    }
}

/* ------------------------------------------------------------ watching */

/*
 * The watched file is <home>/<watch_dir>/<watch_name>. The folder is
 * watched (watch_wd) and so is home (home_wd), for a folder of that name
 * made or moved in: a folder replaced or removed and made again (mv, rm -r,
 * the page writing it after a restart) is watched again, and its file sent.
 *
 * A folder watched again after an inotify event (made: mkdir, tar
 * unpacking a PUT; moved in; the old one moved or removed; a queue
 * overflow) may still be being filled, so its file may be empty or half
 * written. A write that follows brings its own IN_CLOSE_WRITE; but a file
 * written and closed before inotify_add_watch brought its events to no
 * watch. So the file found is sent only if nobody has it open for writing:
 * a read lease (F_SETLEASE F_RDLCK) is granted only then, and while it is
 * held (just for the read) a writer's open() waits. If a writer has it
 * open, its close is seen (the watch is in place by then), and meanwhile
 * the lease is tried again every LEASE_RETRY_MS (lease_retry_at): a writer
 * may keep the file open long after it is whole, or never close it (exec
 * 3>>a.c in a shell, a program asleep with it open read-write), and then
 * no close comes. After LEASE_WAIT_MS (lease_wait_end) the file is sent
 * as it is. Sending a file still being written costs at most a notice on
 * the page (it takes the text, or writes the editor's over it), and the
 * writer's close sends it whole later; never sending it would let the
 * page's next edit replace it unseen. A file sent for any other reason, or
 * a new watch, ends the wait; the retries pause while a job or PUT runs,
 * as the watch does. If the lease cannot be had for another reason,
 * nothing is sent: a file of the page's own PUT then only misses its
 * echo, which the page does not need. WATCH sends the file as it is.
 */
static int watch_wd = -1, watch_dir_fd = -1, home_wd = -1;
static char watch_dir[130], watch_name[130];
static long long lease_retry_at, lease_wait_end; /* 0: no retry waiting */
static struct {
    int valid;              /* a CLFILE with content or "-" since the WATCH */
    long long size;         /* -1: over MAX_FILE */
    unsigned long long hash;
} sent; /* the watched file as last sent (see send_unsent_file) */

enum { SEND_NOW, SEND_IF_CLOSED }; /* how watch() sends the file it finds */

static void send_watched_file(int how);

/* Watch <home>/<dir>/<name> and send the file as it is now, if it exists. */
static void watch(const char *dir, const char *name, int how)
{
    char path[4096];
    lease_retry_at = 0;
    sent.valid = 0;
    if (watch_wd >= 0)
        inotify_rm_watch(inotify_fd, watch_wd);
    if (watch_dir_fd >= 0)
        close(watch_dir_fd);
    watch_wd = watch_dir_fd = -1;
    watch_dir[0] = watch_name[0] = 0;
    if (!safe_name(dir) || !safe_name(name))
        return;
    strcpy(watch_dir, dir);
    strcpy(watch_name, name);
    snprintf(path, sizeof path, "%s/%s", home, dir);
    watch_dir_fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (watch_dir_fd < 0)
        return; /* not there (yet): home_wd says when it is */
    watch_wd = inotify_add_watch(inotify_fd, path,
                                 IN_CLOSE_WRITE | IN_MOVED_TO | IN_MOVE_SELF | IN_DELETE_SELF |
                                     IN_ONLYDIR | IN_DONT_FOLLOW);
    if (watch_wd >= 0)
        send_watched_file(how);
}

/* The regular file fd, of status st, into file_buf: its size, or more
 * than MAX_FILE if it is over (then not read). */
static size_t read_file(int fd, const struct stat *st)
{
    size_t n = sizeof file_buf;
    if (st->st_size <= MAX_FILE) {
        ssize_t r;
        n = 0;
        while (n < sizeof file_buf &&
               ((r = read(fd, file_buf + n, sizeof file_buf - n)) > 0 || (r < 0 && errno == EINTR)))
            if (r > 0)
                n += r;
    }
    return n;
}

static void send_watched_file(int how)
{
    unsigned char *b = file_buf;
    char head[300];
    struct stat st;
    int waiting = lease_retry_at != 0;
    lease_retry_at = 0;
    int fd = openat(watch_dir_fd, watch_name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
        return;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode)) {
        close(fd);
        return;
    }
    if (how == SEND_IF_CLOSED && fcntl(fd, F_SETLEASE, F_RDLCK)) {
        if (errno == EAGAIN) { /* open for writing: try again soon */
            long long now = now_ms();
            if (!waiting)
                lease_wait_end = now + LEASE_WAIT_MS;
            lease_retry_at = now + LEASE_RETRY_MS;
        }
        close(fd);
        return;
    }
    size_t n = read_file(fd, &st);
    close(fd); /* and with it the lease */
    if (n > MAX_FILE) {
        struct put_record *r = put_record_of(watch_dir, watch_name);
        if (r)
            r->seq = 0; /* a change reported: see put_tag */
        sent.valid = 1;
        sent.size = -1;
        frame("CLFILE %s %s t -", watch_dir, watch_name);
        return;
    }
    sent.valid = 1;
    sent.size = n;
    sent.hash = fnv1a(b, n);
    snprintf(head, sizeof head, "CLFILE %s %s %c ", watch_dir, watch_name,
             put_tag(watch_dir, watch_name, b, n));
    frame_b64(head, b, n);
}

/*
 * A PUT into the watched folder is about to run (the learner's programs
 * are stopped, the queued events read). A writer that keeps the file open
 * (cat > a.c, exec 3>a.c, a save stopped before its close) brings no
 * event until it closes, and tar replaces the file under it: what it
 * wrote so far, unless that was sent, is sent now, before tar runs. What
 * it writes after the PUT goes into the file tar replaced and is not
 * reported (its close is, with tar's content).
 */
static void send_unsent_file(void)
{
    struct stat st;
    if (watch_dir_fd < 0)
        return;
    int fd = openat(watch_dir_fd, watch_name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (fd < 0)
        return;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode)) {
        close(fd);
        return;
    }
    size_t n = read_file(fd, &st);
    close(fd);
    long long size = n > MAX_FILE ? -1 : (long long)n;
    if (sent.valid && sent.size == size && (size < 0 || sent.hash == fnv1a(file_buf, n)))
        return;
    send_watched_file(SEND_NOW);
}

/* home/<watch_dir> is the folder watched: an event in home for it is
 * older than the watch (the folder was made just before WATCH, or by the
 * PUT that WATCH waited for), and the watch has seen what came since. */
static int watching_this_folder(void)
{
    char path[4096];
    struct stat a, b;
    snprintf(path, sizeof path, "%s/%s", home, watch_dir);
    return watch_wd >= 0 && fstat(watch_dir_fd, &a) == 0 && lstat(path, &b) == 0 &&
           a.st_dev == b.st_dev && a.st_ino == b.st_ino;
}

static void read_inotify(void)
{
    char b[8192] __attribute__((aligned(__alignof__(struct inotify_event))));
    int changed = 0, rearm = 0;
    ssize_t n;
    while ((n = read(inotify_fd, b, sizeof b)) > 0)
        for (char *p = b; p < b + n;) {
            struct inotify_event *e = (struct inotify_event *)p;
            if (e->mask & IN_Q_OVERFLOW) {
                rearm = 1; /* events were dropped: a change may be among them */
            } else if (e->wd == home_wd && e->len && !strcmp(e->name, watch_dir)) {
                if (!watching_this_folder())
                    rearm = 1; /* the folder was made or moved in */
            } else if (watch_wd >= 0 && e->wd == watch_wd &&
                       e->mask & (IN_IGNORED | IN_MOVE_SELF | IN_DELETE_SELF)) {
                rearm = 1; /* the folder went away or was moved */
            } else if (watch_wd >= 0 && e->wd == watch_wd && e->len && !strcmp(e->name, watch_name)) {
                changed = 1;
            }
            p += sizeof *e + e->len;
        }
    if (rearm && watch_dir[0]) {
        char dir[sizeof watch_dir], name[sizeof watch_name];
        strcpy(dir, watch_dir);
        strcpy(name, watch_name);
        watch(dir, name, SEND_IF_CLOSED);
    } else if (changed && watch_dir_fd >= 0) {
        send_watched_file(SEND_NOW);
    }
}

/* The lease's retry is due (see "watching"): try again, or send. */
static void retry_watched_file(long long now)
{
    if (watch_dir_fd < 0) {
        lease_retry_at = 0;
        return;
    }
    send_watched_file(now >= lease_wait_end ? SEND_NOW : SEND_IF_CLOSED);
}

/* --------------------------------------------------------- jobs and PUT */

static int job_on, job_master = -1, job_exited, job_eof, job_status;
static pid_t job_pid = -1;
static long long job_end_at; /* CLEND at the latest (once run-job exited) */
static size_t job_bytes, job_exit_bytes; /* read in all, read when run-job exited */
static char job_id[80];
static pid_t put_pid = -1;
static char put_id[80], put_dir[130];

/* A job or PUT runs: commands wait, and so do the watch and the end of a
 * shell session that exited. */
static int busy(void) { return job_on || put_pid > 0; }

static void finish_job(void)
{
    if (!(job_status == 254 && job_bytes == 0))
        out_put("\n", 1);
    frame("CLEND %s %d", job_id, job_status);
    if (job_master >= 0)
        close(job_master);
    job_master = -1;
    job_on = 0;
    resume_learner();
    frame("CLPAUSE 0");
    sh_exit_at = now_ms(); /* a shell that ended meanwhile: read what it left */
}

static void start_job(const char *id, const char *limit)
{
    int slave = -1;
    snprintf(job_id, sizeof job_id, "%s", id);
    pause_learner();
    frame("CLPAUSE 1");
    frame("CLBEGIN %s", job_id);
    job_on = 1;
    job_bytes = 0;
    job_exited = job_eof = 0;
    job_master = open_pty(&slave, 1);
    job_pid = job_master >= 0 ? fork() : -1;
    if (job_pid == 0) {
        child_on_tty(slave);
        int null = open("/dev/null", O_RDONLY | O_CLOEXEC);
        dup2(null, 0);
        execl(run_job, "run-job", job_id, limit, (char *)NULL);
        _exit(127);
    }
    if (slave >= 0)
        close(slave);
    if (job_pid < 0) {
        job_status = 254;
        finish_job();
    }
}

static void job_read(void)
{
    char b[4096];
    while (out_queued() < OUT_LIMIT) {
        ssize_t n = read(job_master, b, sizeof b);
        if (n > 0) {
            out_put(b, n);
            job_bytes += n;
            continue;
        }
        if (n < 0 && errno == EINTR)
            continue;
        if (n == 0 || errno != EAGAIN)
            job_eof = 1;
        break;
    }
}

static void start_put(const char *id, const char *dir)
{
    char path[4096];
    snprintf(put_id, sizeof put_id, "%s", id);
    snprintf(path, sizeof path, "%s/put-%s.tar", inbox, id);
    int fd = safe_name(id) && safe_name(dir) ? open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC) : -1;
    if (fd < 0) {
        frame("CLPUT %s 254", put_id);
        return;
    }
    unlink(path);
    /* The learner's programs wait for tar, as for a job but with no
     * CLPAUSE (see "what PUTs wrote"); a change they made before is
     * reported now, before tar can write over it, closed or not. */
    pause_learner();
    read_inotify();
    if (!strcmp(dir, watch_dir))
        send_unsent_file();
    snprintf(put_dir, sizeof put_dir, "%s", dir);
    put_fingerprint(fd, dir);
    snprintf(path, sizeof path, "%s/%s", home, dir);
    put_pid = fork();
    if (put_pid == 0) {
        int null = open("/dev/null", O_RDWR | O_CLOEXEC);
        signal(SIGCHLD, SIG_DFL);
        signal(SIGPIPE, SIG_DFL);
        signal(SIGIO, SIG_DFL);
        become_learner();
        mkdir(path, 0755);
        if (chdir(path))
            _exit(254);
        dup2(fd, 0);
        dup2(null, 1);
        dup2(null, 2);
        /* -m: the files get the guest's time, not the page's (the two
         * clocks differ, and make must not see files in the future) */
        execlp("tar", "tar", "-xmf", "-", (char *)NULL);
        _exit(127);
    }
    close(fd);
    if (put_pid < 0) {
        resume_learner();
        frame("CLPUT %s 254", put_id);
    }
}

static void reap_children(void)
{
    int st;
    pid_t pid;
    while ((pid = waitpid(-1, &st, WNOHANG)) > 0) {
        int code = WIFEXITED(st) ? WEXITSTATUS(st) : 128 + WTERMSIG(st);
        if (pid == job_pid) {
            job_pid = -1;
            job_exited = 1;
            job_status = code;
            job_end_at = now_ms() + JOB_DRAIN_MS;
            job_exit_bytes = job_bytes;
        } else if (pid == put_pid) {
            put_pid = -1;
            if (code == 0)
                put_commit(put_dir);
            else
                put_forget(put_dir);
            resume_learner();
            frame("CLPUT %s %d", put_id, code);
        } else if (pid == shell_pid) {
            sh_exited = 1;
            sh_exit_at = now_ms();
        }
    }
}

/* ------------------------------------------------------------- commands */

static char *queue[MAX_QUEUED];
static int q_head, q_len;

static void command(char *line)
{
    char *arg[4] = {0}, *save = NULL;
    int n = 0;
    for (char *t = strtok_r(line, " ", &save); t && n < 4; t = strtok_r(NULL, " ", &save))
        arg[n++] = t;
    if (!n)
        return;
    const char *a1 = arg[1] ? arg[1] : "", *a2 = arg[2] ? arg[2] : "";
    if (!strcmp(arg[0], "PING")) {
        frame("CLPONG %.64s", a1);
    } else if (!strcmp(arg[0], "RUN")) {
        start_job(a1, a2);
    } else if (!strcmp(arg[0], "TOPEN")) {
        end_session(0);
        if (start_shell(a2) == 0)
            frame("CLTOPEN %.64s", a1);
        else
            frame("CLTEXIT");
    } else if (!strcmp(arg[0], "PUT")) {
        start_put(a1, a2);
    } else if (!strcmp(arg[0], "WATCH")) {
        watch(a1, a2, SEND_NOW);
    }
}

/* TIN and TSIZE act at once; the rest waits, in order, for a job or PUT. */
static void console_line(char *line)
{
    if (!strncmp(line, "TIN ", 4)) {
        long n = b64_decode(line + 4);
        if (n > 0)
            shell_write(line + 4, n);
    } else if (!strncmp(line, "TSIZE ", 6)) {
        int c, r;
        if (sscanf(line + 6, "%d %d", &c, &r) == 2 && c > 0 && r > 0 && c < 10000 && r < 10000) {
            win_cols = c;
            win_rows = r;
            set_winsize();
        }
    } else if (busy() || q_len) {
        if (q_len < MAX_QUEUED && (queue[(q_head + q_len) % MAX_QUEUED] = strdup(line)))
            q_len++;
    } else {
        command(line);
    }
}

static void run_queue(void)
{
    while (q_len && !busy()) {
        char *line = queue[q_head];
        q_head = (q_head + 1) % MAX_QUEUED;
        q_len--;
        command(line);
        free(line);
    }
}

static char line[MAX_LINE + 1];
static size_t line_len;
static int line_skip;

static void console_read(void)
{
    char b[16384];
    ssize_t n = read(0, b, sizeof b);
    if (n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR))
        exit(0);
    for (ssize_t i = 0; i < n; i++) {
        if (b[i] == '\n') {
            if (line_len && line[line_len - 1] == '\r')
                line_len--;
            line[line_len] = 0;
            if (!line_skip)
                console_line(line);
            line_len = 0;
            line_skip = 0;
        } else if (line_len < MAX_LINE) {
            line[line_len++] = b[i];
        } else {
            line_skip = 1; /* too long to be a command: ignore it */
        }
    }
}

static void console_write(void)
{
    ssize_t n = write(1, out + out_off, out_queued());
    if (n > 0)
        out_off += n;
    else if (n < 0 && errno != EAGAIN && errno != EINTR)
        exit(1);
}

/* ------------------------------------------------------------- main loop */

static void on_sigchld(int sig)
{
    int e = errno;
    (void)sig;
    (void)!write(sig_pipe[1], "", 1);
    errno = e;
}

static int until(long long at, long long now, int timeout)
{
    long long d = at - now;
    if (d < 0)
        d = 0;
    return timeout < 0 || d < timeout ? (int)d : timeout;
}

int main(int argc, char **argv)
{
    struct termios t;
    struct sigaction sa;
    if (argc > 1 && !strcmp(argv[1], "--test")) {
        test_mode = 1;
        home = getenv("CLMUX_HOME") ? getenv("CLMUX_HOME") : ".";
        run_job = getenv("CLMUX_RUN_JOB") ? getenv("CLMUX_RUN_JOB") : "./run-job";
        inbox = getenv("CLMUX_TMP") ? getenv("CLMUX_TMP") : "/tmp";
    }
    self_pid = getpid();
    signal(SIGPIPE, SIG_IGN);
    signal(SIGIO, SIG_IGN); /* a writer opening a file under the watch's read lease */
    if (pipe2(sig_pipe, O_NONBLOCK | O_CLOEXEC))
        return 1;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_sigchld;
    sa.sa_flags = SA_RESTART | SA_NOCLDSTOP;
    sigaction(SIGCHLD, &sa, NULL);
    inotify_fd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    if (inotify_fd >= 0)
        home_wd = inotify_add_watch(inotify_fd, home, IN_CREATE | IN_MOVED_TO | IN_ONLYDIR);

    /* Raw input without echo; output processing (\n -> \r\n) as before. */
    if (tcgetattr(0, &t) == 0) {
        t.c_iflag &= ~(IGNBRK | BRKINT | PARMRK | ISTRIP | INLCR | IGNCR | ICRNL | IXON | IXOFF);
        t.c_lflag &= ~(ECHO | ECHONL | ICANON | ISIG | IEXTEN);
        t.c_cc[VMIN] = 1;
        t.c_cc[VTIME] = 0;
        tcsetattr(0, TCSANOW, &t);
    }
    set_nonblock(0);
    set_nonblock(1);
    frame("CLVERSION %d", PROTOCOL_VERSION);
    frame("CLREADY");

    for (;;) {
        long long now = now_ms();
        int timeout = -1;
        struct pollfd p[6];
        int np = 0, i_con = np++, i_out = -1, i_sig, i_ino = -1, i_sh = -1, i_job = -1;
        int room = out_queued() < OUT_LIMIT;
        p[i_con] = (struct pollfd){.fd = 0, .events = POLLIN};
        if (out_queued())
            p[i_out = np++] = (struct pollfd){.fd = 1, .events = POLLOUT};
        p[i_sig = np++] = (struct pollfd){.fd = sig_pipe[0], .events = POLLIN};
        if (!busy() && inotify_fd >= 0)
            p[i_ino = np++] = (struct pollfd){.fd = inotify_fd, .events = POLLIN};
        if (!job_on && sh_master >= 0 && !sh_master_dead && room)
            p[i_sh = np++] = (struct pollfd){.fd = sh_master,
                                             .events = POLLIN | (sh_input_len ? POLLOUT : 0)};
        if (job_on && job_master >= 0 && !job_eof && room)
            p[i_job = np++] = (struct pollfd){.fd = job_master, .events = POLLIN};

        if (!busy() && sh_master >= 0)
            timeout = until(sh_exited ? sh_exit_at + EXIT_DRAIN_MS : fg_next, now, timeout);
        if (job_on && job_exited && room)
            timeout = until(job_end_at, now, timeout);
        for (unsigned i = 0; i < sizeof reaps / sizeof *reaps; i++)
            if (reaps[i].sid)
                timeout = until(reaps[i].at, now, timeout);
        if (!busy() && lease_retry_at)
            timeout = until(lease_retry_at, now, timeout);

        if (poll(p, np, timeout) < 0 && errno != EINTR)
            return 1;
        /* Time spent waiting for the console to take queued output does
         * not count against the drain: that output is the job's. */
        if (job_on && job_exited && !room)
            job_end_at += now_ms() - now;
        now = now_ms();

        if (p[i_sig].revents) {
            char b[64];
            while (read(sig_pipe[0], b, sizeof b) > 0) {
            }
            reap_children();
        }
        if (p[i_con].revents)
            console_read();
        /* A RUN just read started a job: from CLBEGIN on, nothing of the
         * shell or the watch until CLEND, though poll reported them. A PUT
         * just started: the watch waits for its CLPUT (see "what PUTs
         * wrote"). */
        if (i_ino >= 0 && !busy() && p[i_ino].revents)
            read_inotify();
        if (!busy() && lease_retry_at && now >= lease_retry_at)
            retry_watched_file(now);
        if (i_sh >= 0 && sh_master >= 0) {
            if (p[i_sh].revents & POLLOUT)
                shell_flush_input();
            if (!job_on && p[i_sh].revents & (POLLIN | POLLHUP | POLLERR))
                shell_read();
        }
        if (i_job >= 0 && job_master >= 0 && p[i_job].revents)
            job_read();

        /* run-job killed what the job left behind; a writer that escaped
         * (it still holds the job's terminal) gets JOB_DRAIN_MS, or less
         * if it writes more than the terminal held when run-job exited,
         * then the terminal is closed under it. */
        if (job_on && job_exited &&
            (job_eof || now >= job_end_at || job_bytes - job_exit_bytes >= JOB_DRAIN_BYTES))
            finish_job();
        /* Not during a PUT either: ending the session continues the
         * programs the PUT stopped (SIGCONT), and one that ignores SIGHUP
         * would then save under tar. */
        if (!busy() && sh_master >= 0) {
            if (sh_exited && (sh_master_dead || now >= sh_exit_at + EXIT_DRAIN_MS)) {
                end_session(1);
            } else if (!sh_exited && now >= fg_next) {
                check_foreground();
                fg_next = now + FG_POLL_MS;
            }
        }
        for (unsigned i = 0; i < sizeof reaps / sizeof *reaps; i++)
            if (reaps[i].sid && now >= reaps[i].at) {
                signal_session(reaps[i].sid, SIGKILL);
                reaps[i].sid = 0;
            }
        run_queue();
        if (i_out >= 0 && p[i_out].revents)
            console_write();
    }
}
