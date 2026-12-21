#ifndef CAPTURE_OUTPUT_H
#define CAPTURE_OUTPUT_H

#include <sys/types.h>

/*
 * Run a command and capture what it writes to its standard output.
 *
 * argv is a NULL-terminated argument vector. argv[0] is the program to run,
 * searched in PATH like the shell does (execvp). The command's standard
 * output goes into a pipe; standard input and standard error are inherited
 * unchanged. If the program cannot be run, the child exits with status 127.
 *
 * Reads the command's output until end of file. The first size bytes are
 * stored in buf (no '\0' is added); the rest is read and thrown away, so
 * the command never blocks on a full pipe. Then waits for the command and,
 * if status is not NULL, stores in *status what the shell would put in $?:
 * the command's exit code (0-255), or 128 + the signal number if a signal
 * killed it.
 *
 * Returns the total number of bytes the command wrote, which may be more
 * than size. On failure returns -1 and leaves errno set by the system call
 * that failed. On a failure after the pipe was created, both pipe ends are
 * closed, and a child that was started is still waited for.
 */
ssize_t capture_output(char *const argv[], char *buf, size_t size, int *status);

#endif
