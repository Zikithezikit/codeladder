#include <string.h>
static void h(int s) { (void)s; }
int f(void) {
    signal(SIGINT, h);
    return 0;
}
