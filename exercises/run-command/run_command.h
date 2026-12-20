#ifndef RUN_COMMAND_H
#define RUN_COMMAND_H

/*
 * Run a program in a child process and wait for it, like the shell does
 * for a simple command.
 *
 * argv is the argument vector, ending with a NULL pointer. argv[0] names
 * the program; it is searched for in the directories of $PATH unless it
 * contains a '/'. For example {"echo", "hi", NULL} runs echo with the
 * single argument "hi".
 *
 * Returns, like $? in the shell:
 *   - the program's exit code (0-255) if it exited;
 *   - 128 + the signal number if a signal killed it;
 *   - 127 if the program could not be started at all (not found, not
 *     executable): the child then ends with _exit(127).
 * Returns -1 with errno set if fork or waitpid fails. waitpid is retried
 * when a signal interrupts it (EINTR).
 */
int run_command(char *const argv[]);

#endif
