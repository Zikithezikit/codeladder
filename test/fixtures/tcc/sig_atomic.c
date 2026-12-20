static volatile sig_atomic_t flag;
int f(void) { return flag; }
