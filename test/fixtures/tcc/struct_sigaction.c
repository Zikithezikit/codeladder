#include <string.h>
static void on_sig(int s) { (void)s; }
int f(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof sa);
    sa.sa_handler = on_sig;
    return 0;
}
