int f(int status) {
    if (WIFEXITED(status)) return WEXITSTATUS(status);
    return 0;
}
