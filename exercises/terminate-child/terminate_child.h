#ifndef TERMINATE_CHILD_H
#define TERMINATE_CHILD_H

#include <sys/types.h>

/*
 * Stop the child process pid and reap it.
 *
 * First checks with waitpid(..., WNOHANG) that pid is a child of the
 * caller that has not been waited for yet. If it has already ended, it is
 * reaped and no signal is sent. Otherwise sends it SIGTERM, which asks it
 * to end, and waits up to grace_ms milliseconds for it to do so (returning
 * as soon as it has). If it is still running after that, sends SIGKILL,
 * which cannot be caught, blocked or ignored, and waits for it.
 *
 * Waits for pid only, never for any child (-1): other children of the
 * caller are left alone.
 *
 * If status is not NULL, the child's wait status is stored in *status
 * (decode it with WIFEXITED, WEXITSTATUS, WIFSIGNALED and WTERMSIG).
 *
 * Returns 0 if the child ended without SIGKILL, 1 if SIGKILL was needed.
 * On failure returns -1 and leaves errno set by the call that failed:
 * ECHILD if pid is not a child of the caller or was already waited for
 * (then no signal is sent), EINVAL if pid is not positive.
 */
int terminate_child(pid_t pid, int grace_ms, int *status);

#endif
