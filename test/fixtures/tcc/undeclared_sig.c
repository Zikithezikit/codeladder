#include <unistd.h>

int h(int pid) {
    return SIGTERM + pid;
}
