#include <sys/types.h>
int f(unsigned m) {
    return S_ISDIR(m);
}
