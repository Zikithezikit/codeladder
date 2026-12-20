#include <sys/wait.h>
int f(int st) {
    return WEXITSTATUS();
}
