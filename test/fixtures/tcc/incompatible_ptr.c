#include <unistd.h>
#include <sys/wait.h>

int f(void) {
    long status;
    int *p;
    char *s = "x";
    p = s;
    waitpid(-1, &status, 0);
    return *p;
}
