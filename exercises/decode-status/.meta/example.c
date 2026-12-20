#include <errno.h>
#include <sys/types.h>
#include <sys/wait.h>

#include "decode_status.h"

int decode_status(int status, struct child_status *out) {
    struct child_status s = {CHILD_EXITED, 0, 0, 0};

    if (WIFEXITED(status)) {
        s.state = CHILD_EXITED;
        s.exit_code = WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
        s.state = CHILD_KILLED;
        s.signal = WTERMSIG(status);
        s.core_dumped = WCOREDUMP(status) ? 1 : 0;
    } else if (WIFSTOPPED(status)) {
        s.state = CHILD_STOPPED;
        s.signal = WSTOPSIG(status);
    } else if (WIFCONTINUED(status)) {
        s.state = CHILD_CONTINUED;
    } else {
        errno = EINVAL;
        return -1;
    }
    *out = s;
    return 0;
}
