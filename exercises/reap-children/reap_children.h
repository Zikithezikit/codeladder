#ifndef REAP_CHILDREN_H
#define REAP_CHILDREN_H

/*
 * Run work(0), work(1), ..., work(n - 1) at the same time, each in its own
 * child process, and collect their results.
 *
 * Child i ends with _exit(work(i)): it calls work(i) once, and the value
 * work returns (0-255) is the child's exit code. All n children are started
 * before any is waited for. Then every child is waited for as soon as it
 * ends, in whatever order they end, and codes[i] is set to child i's
 * result:
 *   - its exit code if it exited;
 *   - 128 + the signal number if a signal killed it.
 *
 * Assumes the caller has no other children. Returns 0 on success,
 * including when n is 0. If a fork fails, no more children are started,
 * the ones already started are still waited for (and their codes stored),
 * and -1 is returned with errno set by fork. No child is left unreaped in
 * any case. waitpid is retried when a signal interrupts it (EINTR).
 */
int run_children(int n, int (*work)(int index), int codes[]);

#endif
