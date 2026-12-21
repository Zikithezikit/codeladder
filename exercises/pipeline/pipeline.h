#ifndef PIPELINE_H
#define PIPELINE_H

/*
 * Run two commands connected by a pipe, like the shell's  cmd1 | cmd2.
 *
 * cmd1 and cmd2 are NULL-terminated argument vectors; element 0 is the
 * program, searched in PATH like the shell does (execvp). The standard
 * output of cmd1 is connected to the standard input of cmd2. Everything
 * else (cmd1's standard input, cmd2's standard output, standard error) is
 * inherited unchanged. A program that cannot be run exits with status 127.
 *
 * Both commands run at the same time. Waits for both of them.
 *
 * Returns what the shell would put in $? for the pipeline, which is about
 * cmd2, the last command: its exit code (0-255), or 128 + the signal number
 * if a signal killed it. On failure returns -1 and leaves errno set by the
 * system call that failed. On a failure after the pipe was created, both
 * pipe ends are closed, and a command that was started is still waited for.
 */
int run_pipeline(char *const cmd1[], char *const cmd2[]);

#endif
