#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "run_command.h"

int run_command(char *const argv[]) {
    int status;
    pid_t pid;

    pid = fork();
    if (pid == -1) {
        return -1;
    }
    if (pid == 0) {
        execvp(argv[0], argv);
        /* Only reached when execvp failed. _exit, not exit: the child must
         * not flush the parent's stdio buffers or run its atexit handlers. */
        _exit(127);
    }

    while (waitpid(pid, &status, 0) == -1) {
        if (errno != EINTR) {
            return -1;
        }
    }
    if (WIFEXITED(status)) {
        return WEXITSTATUS(status);
    }
    return 128 + WTERMSIG(status);
}
