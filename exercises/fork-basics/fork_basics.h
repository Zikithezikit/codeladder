#ifndef FORK_BASICS_H
#define FORK_BASICS_H

#include <sys/types.h>

/*
 * Create a child process that does nothing but end at once with
 * _exit(exit_code).
 *
 * In the parent, returns the child's process ID without waiting for it:
 * the caller waits. The child never returns from this function. Returns
 * -1 if fork fails (errno set by fork).
 */
pid_t spawn_child(int exit_code);

/*
 * Create a child process and let both processes report who they are, in
 * the file at path.
 *
 * The child creates or truncates the file (mode 0644), writes one line
 *     child pid=<its pid> ppid=<its parent's pid>\n
 * and ends with _exit(0), or _exit(1) if it could not create or write
 * the file.
 *
 * The parent waits for that child with waitpid, then opens the same file
 * for appending (O_WRONLY | O_APPEND, without O_CREAT) and adds
 *     parent pid=<its pid> child=<the child's pid>\n
 * and closes the file.
 *
 * Returns the child's pid. Returns -1 with errno set if fork, waitpid or
 * the parent's open or write fails; the child has been waited for in every
 * case where it was created.
 */
pid_t fork_and_report(const char *path);

#endif
