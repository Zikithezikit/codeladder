#include <unistd.h>
int f(char *cmd) {
    return execvp(cmd, cmd);
}
