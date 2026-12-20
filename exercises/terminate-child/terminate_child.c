#include <errno.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include "terminate_child.h"

int terminate_child(pid_t pid, int grace_ms, int *status) {
    /* Write your solution here. */
    (void)pid;
    (void)grace_ms;
    (void)status;
    return -1;
}
