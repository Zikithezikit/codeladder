#ifndef WAIT_FOR_CHILD_H
#define WAIT_FOR_CHILD_H

#include <sys/types.h>

/*
 * Wait until the child process pid has ended, and return how it ended:
 *   - its exit code (0-255) if it exited normally;
 *   - 128 + the signal number if a signal killed it (like $? in the shell).
 *
 * Waits for that child only, even if other children have already ended,
 * and keeps waiting if waitpid is interrupted by a signal (EINTR).
 *
 * Returns -1 with errno set by waitpid on failure, e.g. ECHILD when pid is
 * not a child of this process or has already been waited for.
 */
int wait_for_child(pid_t pid);

/*
 * Check, without blocking, whether the child process pid has ended.
 *
 * Returns 1 if it has: the child is now waited for, and *result is set to
 * what wait_for_child would have returned. Returns 0 if it is still
 * running (*result is left unchanged). Returns -1 with errno set by
 * waitpid on failure (ECHILD, ...).
 */
int poll_child(pid_t pid, int *result);

#endif
