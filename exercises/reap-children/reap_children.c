#include <errno.h>
#include <stdlib.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include "reap_children.h"

int run_children(int n, int (*work)(int index), int codes[]) {
    /* Write your solution here. */
    (void)n;
    (void)work;
    (void)codes;
    return -1;
}
