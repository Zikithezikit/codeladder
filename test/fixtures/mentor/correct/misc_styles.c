/* Correct code in several common styles that the mentor must not flag. */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/* Assignment inside the condition, parenthesized and compared. */
int first_byte(const char *path) {
    int fd, saved;
    unsigned char c;
    ssize_t n;
    if ((fd = open(path, O_RDONLY)) == -1) {
        return -1;
    }
    n = read(fd, &c, 1);
    saved = errno;
    close(fd);
    if (n == -1) {
        errno = saved;
        return -1;
    }
    return n == 0 ? 256 : c;
}

/* Read a small text file into a local buffer and parse it as a number. */
long read_number(const char *path) {
    char buf[64];
    size_t used = 0;
    ssize_t n;
    int fd = open(path, O_RDONLY | O_CLOEXEC);
    if (fd < 0) {
        return -1;
    }
    while (used < sizeof buf - 1 && (n = read(fd, buf + used, sizeof buf - 1 - used)) != 0) {
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            close(fd);
            return -1;
        }
        used += (size_t)n;
    }
    buf[used] = '\0';
    close(fd);
    return strtol(buf, NULL, 10);
}

/* Returning an open DIR * hands ownership to the caller. */
DIR *open_dir_checked(const char *path) {
    DIR *d = opendir(path);
    if (d == NULL) {
        perror("opendir");
    }
    return d;
}

/* The descriptor goes to the caller through an out-parameter. */
int open_log(const char *path, int *out) {
    int fd = open(path, O_WRONLY | O_CREAT | O_APPEND, 0600);
    if (fd == -1) {
        return -1;
    }
    *out = fd;
    return 0;
}

/* Shared anonymous memory, checked against MAP_FAILED. */
long *shared_longs(size_t n) {
    void *p = mmap(NULL, n * sizeof(long), PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
    if (p == MAP_FAILED) {
        return NULL;
    }
    return p;
}

/* fork with an explicit failure check, child exec + _exit, parent waits. */
int run_quietly(const char *prog) {
    int status;
    pid_t pid;
    fflush(stdout);
    pid = fork();
    if (pid < 0) {
        return -1;
    } else if (pid == 0) {
        int devnull = open("/dev/null", O_WRONLY);
        if (devnull != -1) {
            dup2(devnull, STDOUT_FILENO);
            close(devnull);
        }
        execlp(prog, prog, (char *)NULL);
        _exit(127);
    }
    if (waitpid(pid, &status, 0) == -1) {
        return -1;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : -1;
}

/* Copy with a fixed buffer; the count passed to write is what read returned. */
int copy_fd(int in, int out) {
    char buf[8192];
    for (;;) {
        ssize_t n = read(in, buf, sizeof buf);
        if (n == 0) {
            return 0;
        }
        if (n == -1) {
            if (errno == EINTR) {
                continue;
            }
            return -1;
        }
        for (ssize_t off = 0; off < n;) {
            ssize_t w = write(out, buf + off, (size_t)(n - off));
            if (w == -1) {
                if (errno == EINTR) {
                    continue;
                }
                return -1;
            }
            off += w;
        }
    }
}

/* stat and a size passed explicitly with the buffer pointer. */
int file_kind(const char *path, char *out, size_t size) {
    struct stat st;
    if (lstat(path, &st) == -1) {
        return -1;
    }
    snprintf(out, size, "%s", S_ISDIR(st.st_mode) ? "directory" : S_ISREG(st.st_mode) ? "file" : "other");
    return 0;
}

/* exit() in an ordinary function (not a child) is fine. */
void die(const char *msg) {
    perror(msg);
    exit(EXIT_FAILURE);
}
