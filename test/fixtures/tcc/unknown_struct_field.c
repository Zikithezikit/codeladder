#include <signal.h>
int f(void) {
    struct sigaction sa;
    sa.handler = 0;
    return 0;
}
